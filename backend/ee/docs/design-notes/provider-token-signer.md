# Provider token signer (bridge mode, A′)

In bridge mode (solution A′) Stream Vessel gets each user's storage keys by trading a token it
signs itself at the storage's STS (`AssumeRoleWithWebIdentity`). RustFS trusts this install as an
OpenID provider and is not modified. Code: `provider/signer/` in `ee/`.

## Rules that are load-bearing

- **Nothing that signs exists unless `provider.bridge.enabled` is on** (`@ConditionalOnBridgeMode`),
  and bridge mode starts only in a dedicated install with no other login (`DedicatedInstallCheck`)
  that turned the Enterprise features on (`app.enterprise.enabled`). `BridgeModeOffTest` pins it.
- **The signer is not part of the MCP authorization server.** Never expose a signing key as a
  `JWKSource`, `JwtEncoder` or `JwtGenerator` bean: Spring's authorization server picks those up by
  type, and would then publish the key at `/oauth/jwks` and could sign with it for any
  self-registered MCP client. The keys stay inside `SigningKeyring`; only `WebIdentityTokenSigner`
  signs with them. `McpOAuthBesideTokenSignerTest` runs a whole MCP connection in a bridge-mode
  install and checks that it hands out only opaque tokens and publishes no key.
- **The issuer serves a discovery document and the JWKS, nothing else.** No authorization or token
  endpoint, so RustFS cannot offer it as a console sign-in. RustFS accepts a document with no
  authorization endpoint only with `RUSTFS_IDENTITY_OPENID_HIDE_FROM_UI=on`.
- **A token lasts five minutes at most**, carries a `jti`, `aud` set to the storage's client id
  (one value: RustFS refuses an audience it does not trust), and is logged when signed: subject,
  policies, `jti`, purpose, key id. Never the token. `SignedToken#toString` leaves it out too.
- **The token names plain policy names, as RustFS names them**, in the policy claim
  (`policy-claim`, default `policy`), never in `groups`. The caller chooses them: for a user, their
  direct policies and those of their enabled groups, read from RustFS before each trade.
  RustFS grants exactly these names, and refuses the whole trade (400) when one does not exist, so
  the caller names only policies it has just read. A name in `groups` would grant that RustFS
  group's policies, and RustFS also reads it as a policy name (a group named `consoleAdmin` would
  grant the built-in `consoleAdmin`), so start-up refuses `groups` (and the registered claim names)
  as the policy claim. The signer refuses a null or blank policy, and control characters in a
  subject or policy, which would forge a log line.
- **A key is published at least two minutes before it signs** (`publish-ahead`, default 1h, checked
  at start-up), and kept in the JWKS until every token it signed has expired. See *JWKS refresh*.
- **The private key is stored encrypted** with `EncryptorService`, like a connection's secret key.

## API

`WebIdentityTokenSigner#sign` (its Javadoc is the contract) returns the compact JWS, its `jti` and
its expiry, to the second. Hand the token to the STS once; do not keep it.

The signer is a `@Component` in both roles. The trade and the lookup call it; it
is never reached from a request.

## Issuer

`provider.bridge.signer.issuer` is this install's public base followed by `/be/provider/issuer`. It is
configured, not read from a request, because the worker signs too and it has no request. Plain
`http` is allowed (a provider's internal network) but logged as a warning at start-up: whoever sits
between the storage and this install could replace the JWKS. The server
role serves (anonymous GET, `IssuerSecurityConfig`):

- `/be/provider/issuer/.well-known/openid-configuration`: `issuer`, `jwks_uri`,
  `response_types_supported`, `subject_types_supported`, `id_token_signing_alg_values_supported`
  (RS256).
- `/be/provider/issuer/jwks`: the public half of every key kept.

The storage is configured with `RUSTFS_IDENTITY_OPENID_CONFIG_URL` = the discovery URL,
`CLIENT_ID` = `provider.bridge.signer.audience`, `CLAIM_NAME` = the policy claim and `HIDE_FROM_UI=on`,
with no `CLAIM_PREFIX`. A private issuer address also needs `RUSTFS_OUTBOUND_ALLOW_ORIGINS`.

## Keys and rotation

`provider_signing_keys` (V051): key id, generation, the private JWK encrypted with `app.password`
and its salt, the public JWK, `signs_from`. RS256, 2048-bit RSA.

- The first key is added at start-up. Every instance, server and worker, runs the hourly rotation
  check. The generation is unique, so when two instances add the next key at once, one insert fails
  and is ignored.
- Once the newest key is `key-lifetime` (30d) old less `publish-ahead`, the next one is added,
  signing from `publish-ahead` later.
- The key signing is the newest whose `signs_from` has passed.
- A key leaves once its successor has signed for a token lifetime and a minute more: no token it
  signed is valid, even by an instance whose clock is a little behind.

A KMS or HSM key that never leaves the service is a later option. It would replace
`SigningKeyring`'s storage and `WebIdentityTokenSigner`'s sign call, nothing else.

## JWKS refresh (RustFS 1.0.6)

Read from RustFS 1.0.6's source (`crates/iam/src/oidc/provider.rs`, `runtime.rs`) and pinned by
`ProviderWebIdentityTradeIT`:

- RustFS reads discovery and the JWKS at start-up. It has no timer. When a token arrives and its
  copy is 24 hours old, it fetches both again, and keeps the old copy if that fetch fails.
- A token whose signature it cannot check (an unknown `kid`, or a bad signature) makes it fetch
  discovery and the JWKS again and retry once. Audience and issuer are checked first, so a wrong
  `aud` never causes a fetch.
- At most one fetch a minute per provider, per RustFS node. Inside that minute a token with an
  unknown key gets the last fetch's answer and is refused.
- A fetch replaces the whole key set, so a key missing from the JWKS is dropped.

So **rotating needs no RustFS restart.** A key published at least a minute before it signs is in
any fetch made after its first token could arrive. `publish-ahead`'s floor is two minutes: that
minute, and a minute for clocks a little apart between the instance that adds the key and the one
that first signs with it. The cooldown comes from `ProviderStorageFacts#jwksRefreshCooldown`.

## Exposure

- Whoever holds the key (or the database plus `app.password`) can sign a token for any user with
  any policy, `consoleAdmin` included. Protect it like a RustFS admin key; moving it into a KMS is
  a later option.
- A provider's per-user policies use `${aws:userid}`, which names the user in a traded session.
  Never `${aws:username}`: it does not name the user there.
- RustFS does not use `jti`, so a token can be traded again until it expires. Five minutes bounds
  that.
- RustFS does not cap the keys a trade buys at the token's expiry: `DurationSeconds` is clamped
  to 900–43200 seconds whatever the token's `exp` (`FederatedKeyTradeIT`). The trade asks
  for 900, so a disabled user's last keys run out within 15 minutes.
- RustFS checks neither `nbf` nor `iat`.
