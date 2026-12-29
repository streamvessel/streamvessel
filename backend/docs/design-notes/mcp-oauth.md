# MCP OAuth — design notes

OAuth 2.0 sign-in for `/be/mcp`, which Claude's Connectors Directory requires of any connector that
acts on a user's account, built on Spring Security's authorization server. The `svmcp_` bearer
(`mcp-server.md`) stays alongside it. Rules first; then the
argument and the open question.

## Rules that are load-bearing

- **`app.mcp.enabled` off answers 404 on the whole OAuth server** ahead of Spring Security
  (`FeatureSwitchConfiguration`): `/oauth/**`, both `/.well-known` documents and `/mcp/connect`.
  The authorization server's own endpoints outside `/oauth` (`/oauth2/par`, the device endpoints)
  are named there one by one, so a new endpoint outside `/oauth` must be added to that list.
- **A grant's automations permission is a consent-screen choice, never an OAuth scope.** The consent
  `POST` carries `automations` (`none`, `view` or `manage`, any case; absent is `none`), a line of
  its own beside the file permissions. A client cannot ask its way into it: nothing in the authorize
  request or the scope reads it. Any other value is refused to the client as `invalid_request`
  (`automations: …`), spent as a refused place is, rather than read as `none`, since the user chose
  something the grant would not hold. It waits on the authorization row
  (`consent_automations`, `V046`) and is written to the grant row at code exchange; a row from
  before it is `NONE`. The n8n node's sign-in asks the user for `mcp:read` and `manage`.
- **File permissions are OAuth scopes: `files:list`, `files:read`, `files:write`, `files:delete`,
  `files:history`, `files:purge`** (List, Open, Write, Replace and delete, See history, Purge
  history; `mcp-server.md` § File permissions). `mcp:read`, `mcp:write` and `mcp:full` stay,
  permanently, as shorthands: List+Open, List+Open+Write, and the first four; no shorthand holds
  history. A grant holds the union of what its authorized scopes name (`FilePermissions#fromOAuthScopes`);
  none of ours, or an empty union, is `invalid_scope`. `mcp:*`, `files:history` and `files:purge`
  are advertised, in both metadata documents: a sign-in that asks for `mcp:*` alone asks for exactly
  what it did, and one that names a history scope is offered it unticked. Every client is registered
  for all nine.
- **A request is a ceiling.** The authorize converter (`offeringNarrowerSets`) adds each `files:*`
  scope inside the union the client asked for, and each `mcp:*` shorthand whose set fits inside it;
  no scope of ours asks for all four. The framework accepts a consent only within the requested
  scopes, so the user can narrow what was asked and never widen it. The consent page shows only the
  `files:*` scopes it was handed; a consent posting a shorthand (the page built before this) still
  works.
- **An OAuth grant is a row in `mcp_access_token`, not a second kind of principal.** The bearer
  filter builds the same `McpTokenAuthentication` from it as from a personal token, `tokenId` being
  the grant's id, so `McpCallContext` stays the one place authorization is decided and
  `mcp_token_scope`, the audit row, `McpRateLimiter` and `McpSessionCapFilter` key on the grant
  without a branch. The id is stable across refreshes, which reset neither rate limit nor cap.
- **A grant's places can change after consent** (`mcp-server.md` § Changing a key's places). The
  bearer filter reads the grant's scope rows on every request, so a change applies from the
  client's next call; the consent's copy (`consent_connection_scopes`) is never read again.
- **Tokens are opaque and stored as SHA-256 hashes, never values**: access (`svmcpa_…`) and
  refresh (`svmcpr_…`) tokens, codes and the consent `state`. Distinct prefixes let a refresh token
  presented as a bearer be refused by its shape, and secret scanning tell them apart. The
  framework's `JdbcOAuth2AuthorizationService` stores values, so it is not used.
- **A lookup always hashes what it is given.** The store rebuilds a matched authorization with a
  `sha256:<hash>` placeholder in every slot but the one presented. Only `save` recognises the
  placeholder, since only `save` is handed values the store rebuilt; `findByToken` hashes
  unconditionally. A lookup that honoured the placeholder would make every stored hash a credential.
- **The token package never touches the OAuth tables.** It depends on `McpOAuthGrants`
  (`mcp/token`): `grantOfAccessToken`, the bearer path's single joined query
  (`McpOAuthAuthorizationRepository#findGrantByAccessHash`), and `forget`, which deletes a revoked
  grant's authorizations and spent-refresh rows. `McpOAuthGrantStore` (`mcp/oauth`) implements it
  under `@Profile("server")`; in any other role there is none, so an `svmcpa_` token never verifies.
- **Revoking the grant ends everything at once.** `verify` checks the grant's `revoked_at` and
  `expires_at` on every request, so revoking from the token page cuts the client off on its next
  call, and the revocation forgets the grant's authorizations. `McpTokenService` owns the grant's
  lifecycle: `createOAuthGrant` at code exchange, `revokeGrant` on reuse, `revoke` from the page.
- **A grant always expires**, with the same default and ceiling as `McpTokenService#resolveExpiry`:
  90 days unless the consent screen chose otherwise, at most a year. A refresh never extends it.
  Decided: 90 days stays the default for directory users, though it means reconnecting about four
  times a year; lengthening it would change the rule for personal tokens too.
- **Refresh tokens rotate, and every spent one is remembered.** OAuth 2.1 requires rotation for
  public clients, which Claude is. Each token rotated away from stays in `mcp_oauth_spent_refresh`
  until it would have expired anyway, and presenting any of them revokes the grant. Remembering only
  the last is not enough: a thief who rotates twice (or retries in the window, then rotates) pushes
  the real client's token out of reach, and the client gets a plain `invalid_grant` while the thief
  keeps the grant.
- **One retry: the token spent last may be presented once more within 2 minutes**, through the
  authorization's `previous_refresh_hash`, because Claude retries a refresh whose response it lost.
  The retry gets a fresh pair; the pair issued into the lost response is dropped (its refresh token
  joins the spent ones), and the access token the client holds stays live until its own expiry. A
  second use, or a use outside the window, revokes. The retry flag is an attribute on the rebuilt
  authorization, so a lookup never writes. Decided: a client that receives both responses and keeps
  the first is disconnected, which is the safer failure.
- **A save against a row that has moved on is refused, on every save.** The rebuilt authorization
  carries the version it was read at, `save` answers `invalid_grant` when the row's differs, and
  `@Version` covers the gap before the write. That settles racing refreshes, a code redeemed twice
  at once, and a doubly submitted consent. `McpOAuthAuthorization.version` is a `Long`: a new row
  is told apart by a null version, and a row deleted under a save (its grant revoked mid-request)
  fails the save instead of being re-inserted.
- **A replayed code never creates a grant.** A spent code invalidates the tokens it issued, and
  grant creation requires an access token not invalidated. The bearer query refuses an invalidated
  authorization's current and previous access tokens alike.
- **Only `/oauth/authorize` reads the session.** The framework takes the signed-in principal for
  the request and the consent `POST`, and refuses a consent whose principal differs from the one
  that started it. The consent `POST` is CSRF-exempt like every framework endpoint; the single-use
  internal `state` plus that principal match bind it. Token, registration and metadata read none.
- **A connection limited on the consent screen is limited exactly as a token is**. The
  consent `POST` carries `connection_scopes`, a JSON array in the shape of the token API's `scopes`;
  `TokenScopeRows` checks it for both, running the DTO's Bean Validation constraints by hand (no
  `@Valid` reads a form field) and resolving each connection as the signed-in user, so a place on a
  connection they do not reach is refused. It is checked once, at consent: the places wait on the
  authorization row (`consent_connection_scopes`, `V027`), are copied unchecked into
  `mcp_token_scope` rows in the same transaction as the grant row, because a grant saved without
  them would reach the whole account, and the column is then cleared. Absent or
  `[]` is the whole account, as for tokens; a JSON `null` is refused. Unlike the expiry they cannot
  be clamped into something valid, so a refusal goes back to the client as `invalid_request`, its
  description naming `connection_scopes`, and the authorization is removed, as the framework
  removes a denied one: otherwise going Back and approving again would hand the client a code for
  a flow it was told failed.
- **Every grant shows the consent screen** (`NeverRememberedConsent`). It is the only defence
  against a link that starts a flow on the victim's behalf (*Consent phishing*). Without it the
  framework skips consent for a client approved before, so no grant row is made and the client gets
  tokens that never verify; its consent provider merges previously consented scopes into every new
  consent, so a remembered `mcp:full` would override a later `files:list`; and the default in-memory store grows
  by one entry per client and user.
- **A code or an error goes only to a redirect URI on the allowlist, loopback, or one the
  signed-in user trusts** (*Trusted redirect URIs*). Registration accepts any `https` URI as well,
  so where a code may go is decided at authorize and on every answer, never by registering.
  The allowlist: `RedirectUriPolicy` accepts a URI equal to an entry of `app.mcp.oauth.redirect-uris` (default
  Claude's `https://claude.ai/api/mcp/auth_callback`, ChatGPT's
  `https://chatgpt.com/connector_platform_oauth_redirect`, and the callbacks of the catalogs that
  sign in to scan the server: Smithery's `https://connect.smithery.ai/oauth/callback` and Glama's
  inspector `https://glama.ai/mcp/inspector/oauth/callback` and connector
  `https://glama.ai/api/app/mcp/oauth/callback`, VS Code's `https://vscode.dev/redirect` and
  `https://insiders.vscode.dev/redirect`, Cursor's web callback
  `https://www.cursor.com/agents/mcp/oauth/callback`, and Docker Desktop's
  `https://mcp.docker.com/oauth/callback`), or `http` on `127.0.0.1`, `[::1]` or
  `localhost` on any port, at most five per client, and already encoded: the authorize endpoint's
  answer builds the redirect that way, so a URI it could not build would turn the answer into a 500.
  At authorization the match is exact, except that loopback ignores the port: Claude Code uses
  `http://localhost:<ephemeral>/callback`, and Anthropic requires `localhost` though RFC 8252 (and
  the framework's check) covers only IP literals. Open DCR with arbitrary redirects, honoured for
  everyone, would let anyone register a "Claude" that sends codes to their own host. A refused
  registration (not `https`, not loopback) logs its redirect URIs.
- **A `client_id` that is an HTTPS URL is a Client ID Metadata Document, held to what a
  registration is held to** (*Client ID Metadata Documents*). The document's own `client_id` must
  equal the URL, every redirect URI must pass `RedirectUriPolicy`, and it must be a public client.
  Its `mcp_oauth_client` row is a cache, so authorizations refer to it as to a DCR client's.
- **The document is fetched only through `GuardedHttpsGet`**, the one request to a URL a caller
  chooses: every address the host resolves to must be public (`PublicAddresses`), the socket is
  connected to that checked address, never through a proxy, a redirect is never followed, the
  answer is capped at 5 KiB and the whole exchange at 5 seconds, and at most 8 exchanges run at
  once. Any route to a URL someone else names goes through it.
- **An invalid `client_id` or `redirect_uri` is an error page, never a redirect** (RFC 6749
  §4.1.2.1); every later error goes back to the client as `?error=…&state=…&iss=…`.
- **Every answer the authorize endpoint sends to a client carries `iss`** (RFC 9207), the code and
  every error alike, equal to the metadata's `issuer`, and the metadata says so
  (`authorization_response_iss_parameter_supported`). ChatGPT uses its one fixed callback only for
  a server that promises this, and refuses an answer without it once promised; otherwise it uses a
  callback per connection that no allowlist could name. The framework cannot add it, so
  `IssuerIdentifiedResponses` replaces both response handlers, copying the framework's URL building
  and taking the issuer from the framework's own context. `IssuerIdentifiedResponsesTest` runs the
  stock filter beside ours and requires ours to be its answer plus `iss`, so an upgrade that
  changes the framework's answers fails there rather than drifting from the copy.
- **PKCE S256 is mandatory**; a missing or `plain` challenge is refused before anything is stored.
  A code is single-use. Decided: a wrong verifier does **not** spend the code, unlike
  `ClientAuthCodeService`, because the framework checks it during client authentication, before
  looking at whether the code was used. RFC 6749 and 7636 allow it, the code still expires in 60
  seconds bound to the challenge, and spending it would mean overriding the failure handler.
- **A request naming only foreign scopes is left alone and refused.** Without the converter above,
  a client asking for `mcp:write` could not be granted `files:list` alone.
- **`offline_access` is not advertised**: Claude would add it to the authorize request, and the
  framework refuses a scope the client is not registered for. Every grant gets a refresh token.
- **An unauthenticated or rejected `/mcp` request answers `401` with
  `WWW-Authenticate: Bearer resource_metadata="…"`**, plus `error="invalid_token"` when a token was
  presented. Claude starts sign-in only on a `401`; the `error` makes it refresh, not start over.
- **`resource` and the issuer come from the request's base URL**, never a configured host, through
  `McpEndpoints`, which the `401`, the metadata and the `resource` check share
  (`docs/configuration.md` § Domains). `resource` must equal the URL the user typed, path included.
  The one exception is the dedicated MCP host (`app.mcp.public-url`, *The dedicated MCP host*):
  a request that arrives there gets the configured URL and the web app's authorization server,
  because the path it arrives on is the ingress's rewrite, not the URL the user typed.
  The issuer includes the context path (`https://app.streamvessel.com/be`): every endpoint in the
  metadata is the issuer plus a path, so without `/be` it would advertise endpoints the backend
  does not serve. Its RFC 8414 document therefore lives outside `/be` (*Endpoints*).
- **Every redirect to the web app is server-relative, never `app.front-end.base-url`**: during the
  domain move a user who started on the legacy host has their session there. Sign-in goes to
  `/mcp/connect?continue=…`, which the web app follows only if it starts with
  `/be/oauth/authorize?` (anything else is an open redirect); consent goes through a bounce.
- **Every authorization-server endpoint is under `/oauth/`, never `/oauth2/`**, which Spring's
  OAuth2 client login claims by prefix. That includes `/oauth/introspect`, `/oauth/revoke` and
  `/oauth/jwks`, which the configurer mounts regardless; `McpAuthorizationServerChainTest` fails if
  the chain claims any other route. Introspection and revocation are `denyAll`: a public client
  could authenticate there with a spent code and its verifier through the framework's converter.
- **Use `PathPatternRequestMatcher` for every new matcher and test the URLs in an `E2ETest`**: unit
  tests have no `/be`, so a wrong advertised path passes them (`ClientTokenE2ETest`'s trap).
- **The authorization server's chain is `@Profile("server")`**, like the login chain, and sorts
  first (`HIGHEST_PRECEDENCE`), matching only its own endpoints. `McpSecurityChainOrderTest` finds
  chains by their filters, not their position.
- **The verify path and `HashingAuthorizationService` are not `@Transactional`**: the usage write
  and the purges are `REQUIRES_NEW`, and nesting them deadlocks the pool (as `ClientTokenService`).
  `McpTokenService.revokeGrant` is, so revocation and forgetting land together; it nests no purge.
- **Every framework override is load-bearing and has a test that fails without it**; those tests
  guard Spring Security upgrades, since each override replaces a default chosen on purpose:
  - `OpaqueTokenGenerator` issues refresh tokens to public clients; the framework's generator
    returns none for them on the code grant, and it is the only gate.
  - `PublicClientRefreshAuthentication` authenticates a public client on a refresh, which the
    framework does only on a PKCE code exchange (`invalid_client` otherwise). Token endpoint only.
  - The refresh converter drops any requested scope, so a refresh reissues the whole grant. A
    refresh sending the originally requested scope, wider than what the user granted, would
    otherwise get `invalid_scope`; and since a token is authorized by its grant's file permissions,
    honouring a narrower one would tell the client it holds less than it can do.
  - `reuseRefreshTokens(false)` on every client; the framework's default reuses them.
  - `RedirectUriPolicy`'s authorization check, installed through the `authenticationProviders`
    hook, because the configurer also reads the validator reflectively for its pre-filter.
  - The registration validator is the redirect check alone. The default chain's scope check refuses
    any registration naming a scope, which RFC 7591 allows; its JWK-set check is moot, since the
    converter discards any `jwks_uri`.
  - The registration converter (`McpOAuthClients#fromRegistration`) makes every client public with
    our grant types, scopes and token settings, **overwriting the scopes it asked for**, and the
    same shape is applied to every row read back. **It and the validator stand or fall together**:
    the framework's converter copies requested scopes, and with the check off that lets anyone
    choose their own. Replacing the chain also opts out of checks a later release adds, which no
    test can notice: read the `OAuth2ClientRegistrationAuthenticationValidator` release notes.
  - `NeverRememberedConsent` and the narrowing authorize converter (rules above).
  - `IssuerIdentifiedResponses` as the authorize endpoint's two handlers (rules above).
  - The AS metadata customizer (`describeAuthorizationServer`) keeps an allowlist of claims, lists
    only the two grant types and adds `client_id_metadata_document_supported`. The framework
    advertises introspection, revocation, a JWK set, certificate binding and DPoP whether or not
    they serve anyone, and none can be switched off; an allowlist also keeps a claim a later
    release adds from being advertised unchecked.
  - The consent customizer reads the chosen scopes through the builder, never `build()`, which
    refuses the empty set a denial is; the framework turns a denial into `access_denied` later.
  - A `JwtDecoder` refusing every JWT, set on the chain, not as a bean: enabling DCR turns on
    `oauth2ResourceServer().jwt()` for initial access tokens, so a decoder must exist.

## What Claude's client needs

From Anthropic's [authentication requirements](https://claude.com/docs/connectors/building/authentication),
read 2026-10-03:

| Step | Requirement |
|---|---|
| Start | A `401` from the MCP URL, with `WWW-Authenticate: Bearer resource_metadata="<url>"` |
| Resource metadata (RFC 9728) | `resource` equals the MCP URL exactly; Claude uses only the first entry of `authorization_servers` |
| AS metadata (RFC 8414) | Served at the issuer's `/.well-known/` path, reachable from `160.79.104.0/21` |
| Client identity | DCR (`registration_endpoint`), or CIMD if the metadata advertises `client_id_metadata_document_supported: true` **and** `"none"` in `token_endpoint_auth_methods_supported`; otherwise Claude falls back to DCR |
| Authorize | PKCE S256 on every request; `code_challenge_methods_supported: ["S256"]` advertised |
| Redirects | `https://claude.ai/api/mcp/auth_callback`; loopback on any port for Claude Code |
| Scopes | Taken from `scope` in the `401`'s `WWW-Authenticate`, else `scopes_supported`; Claude adds `offline_access` if that scope is listed |
| Token endpoint | `application/x-www-form-urlencoded`; `invalid_grant` for a dead refresh token; rotation for public clients; under 10 s (30 s for refresh) |
| Refresh | Claude refreshes on a `401` and up to five minutes before expiry |

## The grant is the token row

`V026` adds `kind` (`PERSONAL` or `OAUTH`, a string like `scope`) to `mcp_access_token` and makes
`token_hash` and `token_prefix` nullable, since an `OAUTH` row has no secret of its own and Postgres
allows many NULLs under `UNIQUE`; `mint` always sets both. Never fill them with the hash of anything
derivable, such as the authorization id: `verify` would accept that string as a bearer. On an
`OAUTH` row `name` is the client's `client_name` (so the token page reads "Claude"),
`scope` the file permissions the authorized scopes name (`V052`) and `expires_at` the grant's
absolute expiry.

New tables, without foreign keys like the rest of the schema:

- **`mcp_oauth_client`**: `id`, `client_id`, `client_name`, `redirect_uris` (one per line),
  `created_at`. No secret column; scopes, grant types and token settings are applied in code.
- **`mcp_oauth_authorization`**: client, principal name, `authorized_scopes`, the request field by
  field (`request_authorization_uri`, `request_redirect_uri`, `request_state` are `TEXT`: the
  client's values, of no fixed length), `consent_user_id`, `consent_expires_at`, `grant_id`, and a
  hash, issue time, expiry and invalidated flag for each of state, code, access and refresh;
  previous access and previous refresh keep a hash plus expiry, or rotation time and retried flag.
  Each hash is unique. `V027` adds `consent_connection_scopes`, the consent's places until the code
  is exchanged. Not stored: the access token's scopes (always the authorized ones), the file
  permissions (read from `authorized_scopes` at exchange, so the row needs no second copy), the
  grant type and request client id, and the retry flag.
- **`mcp_oauth_spent_refresh`**: `hash`, `grant_id`, `expires_at`.

**Lifetimes.** A code lasts 60 seconds, an access token 1 hour. A refresh token expires after 30
days unused, renewed by each rotation, and dies with the grant: a lookup refuses any token whose
grant is revoked or expired. During a refresh two access tokens are live: Claude refreshes up to
five minutes early with calls still in flight, so the old one lasts until its own expiry rather
than turning every proactive refresh into a burst of `401`s.

## Why Spring's authorization server

Spring Security 7.1 ships it as a library (`spring-security-oauth2-authorization-server`), used
without the Boot starter so no auto-configured chain joins ours. Out of the box (7.1.1) it stores
token values, issues no refresh token to a public client and treats only IP literals as loopback.
A spike closed each gap with an override, then removed them one at a time; a test failed each time,
and those tests are the upgrade guard. The trade-off: about 900 lines of ours, 420 of them the
store, plus one assumption the framework does not promise (below), against the framework owning
parsing and validation, RFC-shaped errors, PKCE, the consent `state`, code-reuse invalidation, the
metadata document and the DCR response.

## The hash-only store

`HashingAuthorizationService` relies on the framework reading a token value back out of an
authorization only when it looked it up by that value. Checked against the 7.1.1 sources, **it is
the assumption most likely to break on an upgrade**; the test that dumps every stored field and
asserts no issued value appears is its guard.

It is also where refresh policy lives, being the one place that sees every lookup. The principal is
stored by name and rebuilt as a plain authentication, so no session principal is serialized and no
principal type needs a Jackson allowlist entry. The consent choices (who approved, the grant's
expiry) travel as an attribute attached when the authorization is looked up by `state`, filled in
by the consent customizer and written by `save`; nothing else writes the row during consent. Every
refusal is an `OAuth2AuthorizationCodeRequestAuthenticationException` with no request attached:
the authorize endpoint casts whatever fails to that type, and the token endpoint takes any
`OAuth2AuthenticationException`. The grant row is created in `save`, after the save recording the
code exchange, so a code redeemed twice at once leaves no grant for the loser; if a replay still
wins the write that links it, the grant is revoked rather than left looking like a connection.

## Endpoints

Paths are set in `AuthorizationServerSettings`.

- **`GET /be/.well-known/oauth-protected-resource/mcp`**: the resource-server support that DCR
  switches on. `describeMcp` pins `{base}/be/mcp` as the resource whatever the path, `{base}/be` as
  the only authorization server and our scopes, and keeps an allowlist of claims. The `401`
  points here, so it can live under `/be`.
- **`GET /be/.well-known/oauth-authorization-server`**: RFC 8414, cut to an allowlist (overrides
  above): our scopes, only `none` for token endpoint authentication, the two grant types, the
  RFC 9207 flag and `client_id_metadata_document_supported`.
- **`POST /be/oauth/register`**: open DCR. `client_name` is stripped of control characters and
  capped at 100, since the consent screen shows it.
- **`GET /be/oauth/authorize`**: signed out, redirects to
  `/mcp/connect?continue=/be/oauth/authorize?…` on the same host. Signed in, the framework validates
  and redirects to `/be/oauth/consent?client_id=…&scope=…&state=…` (it resolves a relative consent
  page against the context path), which a filter on the chain bounces to `/mcp/connect` with the
  same query. `state` is the framework's consent state, not the client's.
- **`GET /be/api/mcp/oauth/clients?clientId=…[&state=…]`** (ours, session): `{clientId, name,
  redirectHosts, loopbackOnly, documentHost, redirectHost, redirectBasis, trustedSince}` for the
  consent page. `documentHost` is the host publishing a metadata document, null for a DCR client.
  The last three, and `loopbackOnly` for this request alone, come with `state` (*Trusted redirect URIs*). The older `/clients/{clientId}` form stays, but cannot
  carry a URL: the container refuses an encoded slash in a path.
- **`POST /be/oauth/authorize`**: the consent: `client_id`, `state`, `scope`, `expires_in_days`,
  `connection_scopes` (rules above). No scope is a denial. Answered with a redirect to the client's callback.
- **`POST /be/oauth/token`**: `authorization_code` and `refresh_token`.

The framework ignores RFC 8707's `resource`, so `requireOwnResource` refuses one other than
`{base}/be/mcp` with `invalid_target` at the validated callback; a request naming none passes.

**The root well-known path.** RFC 8414 puts the metadata at
`https://app.streamvessel.com/.well-known/oauth-authorization-server/be`, outside `/be`. If the
ingress sends paths outside `/be` to a static site, its catch-all page answers **`200` with
`index.html`**: a broken document, not a missing one. So the ingress needs one rule ahead of `/`:
the prefix `/.well-known/oauth-authorization-server/be` to the backend, rewritten to
`/be/.well-known/oauth-authorization-server`. Any other path a prefix rule catches reaches the
backend as one nothing serves, and gets a `401`.

Anything in front of the backend that challenges bots (a WAF, a bot-protection rule) must let
Claude's servers through to discovery, `/oauth/register` and `/oauth/token` — they call from
Anthropic's published egress range, not from a browser. A challenge there breaks discovery.

## The dedicated MCP host

Users add `https://mcp.streamvessel.com` as their MCP server: the bare origin, no path. Sign-in stays
on `https://app.streamvessel.com/be`, where the user's session already lives. RFC 9728 lets a
resource and its authorization server sit on different hosts, and this is what that buys: a user
approving a connection is not asked to sign in again on a host whose cookies they never had, the
Google and GitHub login callbacks stay on the one host they are registered for, and the emailed
magic link (built from `app.front-end.base-url`) signs in the host the flow is on.

- **The ingress does the routing.** On the `mcp.` authority, `/.well-known/oauth-protected-resource`
  goes to the backend rewritten to `/be/.well-known/oauth-protected-resource`, and everything else
  to `/be/mcp`. Both rules sit above the path-only ones. The backend never sees the
  bare origin, only `/be/mcp` with `Host: mcp.streamvessel.com`.
- **`McpEndpoints` picks the shape by the request's origin** (scheme, host and port, after the
  `RemoteIpValve`), compared against `app.mcp.public-url`. There, the `resource` is that URL without
  a trailing slash, the `401` names `https://mcp.streamvessel.com/.well-known/oauth-protected-resource`
  (RFC 9728 puts the well-known prefix between the origin and the resource's path, which is empty),
  and the metadata names the web app's authorization server, `app.front-end.base-url` plus the
  context path, as the only one: the host the emailed magic link signs in, so the two cannot drift
  apart. On every
  other host nothing changes: `{base}/mcp` and `{base}`, from the request, so connectors added at
  `https://app.streamvessel.com/be/mcp` keep working.
- **The authorization server accepts both resources.** The authorize request arrives on the web
  app's host, so `requireOwnResource` accepts that host's `/be/mcp` and the dedicated URL. A
  trailing slash is ignored: a client that parses `https://mcp.streamvessel.com` sends it back as
  `https://mcp.streamvessel.com/`.
- **Discovery there is RFC 9728 only.** Every other path on that host is rewritten onto `/be/mcp`,
  so the 2025-03-26 fallback of fetching `/.well-known/oauth-authorization-server` from the
  resource's own origin finds nothing; a client that needs it keeps the `app.` URL.
- **Tokens are not bound to a host.** A grant made through either resource works on both, as a
  personal token always has. Nothing about the bearer path changed.
- **`app.mcp.public-url` is a bare origin, and blank turns the dedicated host off.** A path, query
  or fragment refuses to start, since the ingress sends every path on that host to `/be/mcp`. The
  test properties set a `.test` one.
- **Bot protection in front of `mcp.` must let Claude's servers through too**, as on `app.`.

Tests: `McpEndpointsTest` (the origin match), `McpOAuthFlowTest` (the `401`, the metadata and the
`resource` check on the dedicated host), and `McpOAuthE2ETest` (the same over a socket, with the
forwarded headers the ingress sends, ending in a tool call).

## Scopes and the consent screen

`scopes_supported` is `mcp:read mcp:write mcp:full files:history files:purge`; `files:list
files:read files:write files:delete` are accepted and not advertised (rules above). The consent page
offers the file permissions
that its `scope` lists as `files:*` (the ceiling), with the same presets as the token dialog, and
submits the ones the user keeps as one `scope` each; the token response's `scope` reports them. A
page built before this submits one `mcp:*` tier, which still works. Expiry is a preset (30, 90 or 365 days) or a custom
number of days, sent as `expires_in_days`; the server clamps it to 1–365 and takes 90 when absent,
since a refusal would strand the user mid-flow. Deny posts no scope and no expiry. Where it works is the token dialog's choice too, "All
connections" or places on the user's S3 and Azure connections, posted as `connection_scopes`
only when limited. `/mcp/connect`
exists on the web build only. The page reuses `create-mcp-token`'s controls and must show the
client name, marked self-declared; the redirect host in plain text (the MCP spec requires it), with
a stronger warning when every redirect ends on this computer (loopback, or VS Code's
redirector); and the account it is approving as.

For an `OAUTH` grant, `McpCallContext#requireOperations` tells the user to reconnect in their AI
client and allow the missing permission rather than citing a token, since they never handled one.

## Consent phishing, and what bounds it

Anyone can register a client and send someone an `/oauth/authorize` link; the victim's browser
supplies the session. If the victim approves, the code goes to `claude.ai` in the **victim's**
browser, and whether the attacker can use it depends on Claude binding `state` to the browser that
started the flow, outside our control. The allowlist confines codes to Claude's callback or the
victim's machine; it cannot tell whose Claude session started the flow.

What bounds it: consent is never skipped, the screen says plainly that it connects an AI client the
user just started from, and the grant appears on the token page under its client name, where
revoking it ends it at once. The same shape of residual risk as `client-token-auth.md` records for
the extension callback. Anything that relaxes the allowlist, skips consent, or lengthens the
request's lifetime should be measured against this case.

## Trusted redirect URIs

A user can add up to 10 exact `https` redirect URIs on the MCP page
(`/api/mcp/oauth/trusted-redirect-uris`, `mcp_trusted_redirect_uri`, `V036`), so an app no
allowlist names, such as one they run themselves, can sign in to **their** account. Rules that are
load-bearing:

- **Only the user's own web session changes the list.** `POST` and `DELETE` call
  `requireWebSession`, so a packaged client's bearer cannot widen it. A link someone else sends is
  the attack (*Consent phishing*); it can register any client, but cannot put that client's URI on
  the victim's list.
- **Registration accepts any `https` URI; authorize decides.** DCR happens before anyone signs in,
  so no user's list can be checked there. `RedirectUriPolicy#authorizationValidator` runs twice for a
  signed-out user (the framework's pre-filter, then the provider after sign-in): anonymous, a URI off
  the allowlist passes so the user reaches sign-in; signed in, it must be on their list, or the
  answer is `untrusted_redirect_uri`.
- **Nothing is sent to an untrusted URI, ever.** Both authorize handlers go through
  `RedirectUriPolicy#mayAnswer` for the request's principal (`answerTrusted`, `refuseTrusted`).
  Anything that fails it signed in is a server-relative redirect to
  `/mcp/connect?untrusted_redirect_uri=…`, which names the URI as text and never links to it.
  Signed out, the framework's own PKCE or scope errors go through sign-in and the request repeats,
  so a user who does trust the URI gets the client's real error rather than "untrusted". Without this, any authorize link naming an unknown URI would be an open
  redirect off this host. `signedOutAnUntrustedRedirectReachesSignInAndNoErrorReachesTheClient`
  fails if the guard is removed.
- **The page can add the URI, behind a typed confirmation, and repeat the request.** The redirect
  carries `retry`, the refused authorize request's path and query (only for a GET; a consent POST's
  state is spent), which the page follows only if it is this authorize endpoint, as it does
  `continue`. Adding asks the user to type the host. That step is the speed bump the phishing case
  needs: one click from a link someone sent would make the list no defence at all.
- **A trusted URI is offered every permission, as an allowlisted one is.** Decided: the user who
  trusts their own app may grant it all four; the consent screen still asks for each. The consent customizer
  re-checks that the URI is still trusted, since it may have been removed after the authorize request.
- **Removing a URI revokes every grant the user approved through it, and drops every code approved
  through it and not yet exchanged** (matched on the authorization's `consent_user_id` and
  `request_redirect_uri`). Without the second half a code in its 60 seconds becomes a grant after
  the removal; `removingATrustedRedirectStopsACodeStillInFlight` fails without it. The list row is
  deleted and committed first, so no new consent passes; then the unexchanged codes and the grants go
  in one transaction, codes first, so an exchange racing the delete fails its version-checked save
  and the lookup sees every grant there will be. If that transaction fails, the row is put back and
  the error rethrown, so the user can remove it again rather than hold live grants through a URI a
  retry could no longer find (`TrustedRedirectUrisTest`).
- **The consent screen names this request's redirect and why it may receive the code.** The page
  sends the consent `state` to `GET /api/mcp/oauth/clients`, which finds the signed-in user's own
  pending authorization by its hash (404 for anyone else's) and answers `redirectHost` and
  `redirectBasis` (`ALLOWLISTED`, `LOOPBACK` or `TRUSTED` with `trustedSince`). The registered
  hosts alone would let a client list `claude.ai` beside its own host.
- **Adding a URI is emailed and audited; removing one is audited.** `TrustedRedirectUriMailer`
  writes to the account's address (the after-the-fact signal for a phished user, as a new SSH key is
  announced): the host first, when and to which account, and the full address with a zero-width
  space after the scheme so a mail client never links the host the user may have been phished into
  trusting, and `audit_log` gets `trusted_redirect_uri_added` / `_removed` with the URI as
  `target` and no `token_id`, only while the account keeps the log on. Neither failure fails the
  change.
- **A host the browser and Spring read differently is refused**, at registration and on the list:
  one with a percent escape (Spring keeps `good.com%2eevil.com` literal; the browser goes to
  `good.com.evil.com`) or one `java.net.URI` cannot read (`my_app.example`). `RedirectUriPolicy#hostOf`
  is the one reader of a host shown to a user. An https URI no user could trust cannot register.
- **Exact match, as typed.** No wildcards, no port relaxing, no `#fragment` or user info, at most
  2000 characters; a URI already on the allowlist is refused as needless. Two adds racing on one
  URI meet at the unique constraint, and the loser is answered the winner's row; two different
  ones racing at the cap may overshoot it by one, which is accepted.

What it gives up: a user talked into typing the host and approving is phished with whatever permissions
they keep, all four included. That is bounded by the typed host, the warnings beside it, the consent
screen naming the address as one the user trusted themselves, the email, and
the grant on the MCP page, where removing the URI disconnects it.

## Client ID Metadata Documents

[draft-ietf-oauth-client-id-metadata-document](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/):
the client's `client_id` is the HTTPS URL of a JSON document describing it, so it never registers.
Claude uses it when the metadata says `client_id_metadata_document_supported: true` and lists
`none`, and falls back to DCR otherwise; DCR stays for every client that does not. Spring Security
7.1 has no support, so `McpOAuthClients#findByClientId` resolves such an id itself, and everything
after that lookup is the framework's, unchanged.

- **The URL** (`ClientMetadataDocuments#requireClientIdUrl`): `https`, port 443, a path other than
  `/`, no query, fragment, user info or dot segment, at most 512 characters (the column). The draft
  only discourages a query; refusing it keeps one document from having many ids.
- **The document**: a JSON object whose `client_id` is the URL exactly, 1 to 5 `redirect_uris` each
  passing `RedirectUriPolicy#registrable`, no `client_secret`, and `token_endpoint_auth_method`
  absent or `none`. `client_name` goes through `displayName`. Everything else is ignored, since
  `shape` sets scopes, grants and token settings for every client.
- **The cache is the row.** `id` is the SHA-256 of the URL, so racing first fetches write one row.
  `metadata_fetched_at` (`V028`) is when; a row is used for 24 hours (`DOCUMENT_FRESH_FOR`), then
  fetched again on the next lookup. HTTP caching headers are not read.
- **A fetch that fails keeps the copy; a document that is refused deletes it.** The host being
  down must not disconnect every user of the client, and the copy was valid when fetched. An answer
  that is not a JSON object with a `client_id` counts as down, not refused: a CDN or gateway error
  page served with `200` says nothing about what the publisher meant. A document that fails the
  checks means its publisher changed it, so the client is unknown (`invalid_client` at the token
  endpoint, an error page at authorize) and its row is deleted, by the id the URL determines rather
  than the row read before the fetch, since a racing lookup may have stored one meanwhile; otherwise
  a later outage, or a restart, would fall back to the copy it superseded. That suspends its connections rather than ending
  them: their authorizations rebuild to nothing, answered with `invalid_grant` (a code issued
  before the deletion included), and their grants stay on the users' token pages; once the
  publisher fixes the document, the next fetch writes the same row id, the SHA-256 of the URL, and
  they work again. Either failure is remembered for a minute (`FAILED_FETCH_REMEMBERED_FOR`, at
  most 1000 URLs) so a broken or hostile URL is not fetched on every request, and each is logged
  at most once a minute (`LogThrottle`), since any caller can name a fresh URL. Two things are
  never remembered: a client id that fails the URL rules, which is checked before the lookup and
  costs nothing to check again (remembering it would let an anonymous caller park a megabyte key
  per request), and a fetch refused because all 8 slots were taken (`GuardedHttps.Busy`), which
  says nothing about the URL.
- **Who can make the server fetch.** Any lookup reaches the fetch, the unauthenticated authorize
  request and the token endpoint included, since the framework looks the client up before it looks
  at the session. So the guard's limits, not authentication, are what bound it: anyone can make
  the server send one GET to a public HTTPS host of their choosing, at most once a minute per URL
  and 8 at a time across all of them, and read nothing of the answer but whether it was a valid
  document. The 8 count until an exchange actually ends, not until its caller gives up: a DNS
  lookup cannot be interrupted and can outlive the total, so a nameserver that never answers would
  otherwise let fresh hostnames pile up stuck threads. A flood is refused, never queued, and a
  cached client never fetches, so connected clients are untouched by it. There is no memory per
  host, so different paths on one host each get their fetch.
- **The consent screen** can show `documentHost`, which unlike the name the client cannot choose.

**Why a socket, not `java.net.http.HttpClient`.** The JDK client resolves the host itself and offers
no way to pin the address it connects to, so a check before the request could be answered by one
DNS record and the connection by another (rebinding). `GuardedHttpsGet` (through `GuardedHttps`, the
core it shares with the webhook sender `GuardedHttpsPost`) resolves once, refuses the
host if **any** address is not public, connects to a checked one and runs TLS over that socket with
SNI and HTTPS endpoint identification, so the certificate is still verified against the name.
HTTP/1.1 with `Connection: close`, identity encoding, `Content-Length`, chunked or read-to-close;
nothing else. `PublicAddresses` refuses loopback, private, shared-NAT, link-local (the cloud
metadata service), multicast, documentation and reserved ranges, IPv6 unique- and site-local, the
special-use blocks inside global unicast (2001::/23 with Teredo and benchmarking, 3fff::/20,
5f00::/16), and judges IPv4-mapped, NAT64 and 6to4 addresses by the IPv4 address inside. Tests:
`PublicAddressesTest`, `GuardedHttpsGetTest` (HTTP over a loopback socket, the dialed address,
the in-flight cap with a lookup that ignores interrupts, and a real TLS handshake that must refuse
a trusted certificate for another name), `ClientMetadataDocumentsTest`, and the CIMD cases in
`McpOAuthFlowTest` against a stub fetcher.

## Housekeeping

Registration is where the tables grow, so `McpOAuthClients#save` purges, at most once per
`PURGE_INTERVAL` (5 minutes), since registration is open and unthrottled. Each delete is bounded
(200 rows), oldest-first and `REQUIRES_NEW`; a failure is logged and the registration stands. It
removes authorizations abandoned for an hour (`grant_id IS NULL`), authorizations whose refresh
token expired, expired spent-refresh rows, and clients older than 24 hours that no authorization
refers to (DCR makes one per connection). A CIMD client never registers, so every lookup of one
also runs the purge, under the same interval; its row ages from its last fetch, so a fresh row is
never removed under the request that read it. It filters and orders by
`COALESCE(metadata_fetched_at, created_at)`, which `V028` indexes as an expression; a plain index
on either column could serve neither. A stale row served because its fetch failed can be:
the authorization then refers to a missing row until the next successful fetch writes the same id
again, the SHA-256 of the URL. A revoked grant's own row stays, as a personal token's
does, for the audit trail.

**No per-IP rate limit on `/oauth/register` or `/oauth/token`.** `OAuthEndpointRateLimitFilter` was
deleted: Claude's servers call these from Anthropic's shared egress range (`160.79.104.0/21`), so a
per-IP limit puts every Claude user in one bucket and would eventually block refreshes for all of
them. It was only a cost bound, never a security control.

## Open question

- **Redirect URIs for further MCP clients.** Each needs its exact callback taken from the
  client's own documentation or source and added to `app.mcp.oauth.redirect-uris`, never a
  wildcard. Added so far, with where each was checked:
  - VS Code: `https://vscode.dev/redirect` and `https://insiders.vscode.dev/redirect`, registered
    together with `http://127.0.0.1/` and `http://127.0.0.1:33418/` (`fetchDynamicRegistration` in
    `src/vs/base/common/oauth.ts`). When 33418 is taken it authorizes on a random loopback port,
    which the loopback rule already accepts (https://github.com/microsoft/vscode/issues/278512). `vscode.dev/redirect` is a
    server-side redirector that passes the code on to a `vscode://` URI or a loopback address named
    by the request's `state`, and refuses any web host (checked by request, 2026-10-16), so its
    risk is loopback's: any local program or VS Code extension could receive the code. The
    consent screen therefore counts it as ending on this computer (`loopbackOnly`,
    `RedirectUriPolicy#endsOnThisComputer`) and shows the stronger warning.
  - Cursor: `https://www.cursor.com/agents/mcp/oauth/callback` for the web app and Cursor Agents,
    and `http://localhost:8787/callback` for the desktop app, already loopback (Cursor's MCP docs).
    Older Cursor builds sent `cursor://anysphere.cursor-mcp/oauth/callback` instead; Cursor's
    documentation no longer names it, so it is not listed. Any program can claim a custom scheme,
    so adding it would deserve the consent screen's loopback warning too.
  - Docker Desktop: `https://mcp.docker.com/oauth/callback` (`DefaultRedirectURI` in
    docker/mcp-gateway). The page hands the code on to `docker-desktop://external-oauth2/exchange`
    (https://github.com/docker/mcp-gateway/issues/347), so like `vscode.dev/redirect` it counts as ending on this computer.
  - ChatGPT's per-connection `https://chatgpt.com/connector/oauth/{callback_id}` is not listed and
    need not be.
