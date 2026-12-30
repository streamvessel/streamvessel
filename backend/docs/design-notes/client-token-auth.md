# Client-token sign-in — design notes

Bearer sign-in for packaged clients (the Chrome extension and the desktop app). Where this note says
"the extension", the desktop app does the same unless "The desktop app's callback" says otherwise.

Rules first — what a change must not break. The sections after them carry the argument.

## Rules that are load-bearing

`ClientTokenSecurityConfig`, a **third** security chain, for the
extension's opaque `svcs_` bearer (`client_access_token`, minted at `/auth/token/otp`):

- Its `securityMatcher` is `allOf(header, anyOf(GET /auth, DELETE /auth/token, /api/**))` — the
  whole account API. The extension is a second interface to the account, so a stolen token is worth
  what a stolen session is; that was priced in when the alternative was re-reviewing a route
  allowlist once per surface until it enumerated the API anyway.
- **The routes that mint a token must stay outside that matcher**, which selects on the header being
  present. Under `anyRequest().authenticated()` a client holding a dead token would have its
  replacement request 401'd before the controller ran, and could never sign in again. They are
  outside `/api/**`, which is what keeps them anonymous — a matcher widened to bare "has a bearer
  header" would claim them. `ClientTokenScopeGuardTest` enumerates the routing table and fails if
  the matched set reaches anything else.
- `AuthService.getUser()` resolves a `ClientTokenAuthentication` by the user id it carries, never
  by its name (`SignedInUser.idOf`; see `docs/design-notes/user-identities.md`).
- Compose it as `allOf(header, anyOf(a, b))`. There is no varargs `securityMatcher`, so
  `allOf(header, a, b)` compiles and matches **nothing**.
- Match with `PathPatternRequestMatcher`, **never** `request.getRequestURI()` — the `/be` context
  path is absent from the unit-test properties, so a URI matcher passes every unit test and fails in
  production. `ClientTokenE2ETest` is the only tier that catches it.
- `ClientTokenService` is **not** `@Transactional` anywhere: its purge is `REQUIRES_NEW`, and nesting
  that holds two pooled connections per call — a deadlock at three concurrent callers against
  `maximum-pool-size=5`. Same for `LoginChallengeService` and `McpTokenService.verify`.
- `/auth/token/*` is CSRF-exempt and must keep delegating to `LoginChallengeService`, the only thing
  enforcing the OTP rate ceilings. The extension cannot call `/auth/otp/request` at all — it is
  CSRF-protected and an extension build has no route to a CSRF token.
- **OAuth sign-in is run by the backend, not the extension** — it opens
  `/oauth2/authorization/{provider}?client_callback=&code_challenge=`, we finish the flow and
  redirect to `https://<id>.chromiumapp.org/?code=`, and `POST /auth/token/exchange` trades that
  code for a bearer. GitHub allows one callback URL per OAuth app and ours is the web app's, which
  is why there is no client-side alternative.
- **The challenge is mandatory and the column is NOT NULL.** One callback URL is shared by every
  install of a published build, so PKCE is the only thing binding a code to the browser that started
  the flow. A missing challenge or an unallowlisted callback is a 404 *before* the provider round
  trip, never a completed login with nowhere to go.
- **Build the redirect from `ClientCallbacks.resolve`, never from the `client_callback` parameter**,
  and append nothing but `?code=`, or the fixed `?error=sign_in_failed`. Matching is exact string equality — a prefix match accepts
  `https://<id>.chromiumapp.org.evil.com/`. The desktop app's `http://127.0.0.1:<port>/callback` is
  the one entry with a variable part, and only the port, parsed as a number, is taken from the
  request. It reads `app.chrome-extension.ids`; the singular
  `app.chrome-extension.id` switches on a credentialed `/**` CORS mapping as a side effect.
- **The auth window shares the browser's cookie jar**, so the callback runs on the web app's session
  and Spring migrates it. End it *unless* it already belonged to the same person — invalidating
  always signs the user out of the web app, never invalidating lets one account's extension sign-in
  take the web app over as that account. Compare by address through `PrincipalEmail`, not
  `getName()`, or one person via two providers reads as two; carry it as a hash, since the state
  passes through the identity provider.
- **The auth code is claimed before its verifier is compared**, so a failed exchange spends it.
  `ClientAuthCodeService` is not `@Transactional` and its callers must not be, for the same
  two-connections-per-call reason as `ClientTokenService`.
- `POST /auth/google` and `/auth/github` are **gone** — the client-side PKCE login this replaced.

## A third security chain

`ClientTokenSecurityConfig` authenticates the extension's opaque `svcs_` bearer
(`client_access_token`, SHA-256 hashed, minted at `/auth/token/otp`). It sits alongside the
session/OAuth2 chain and the MCP bearer chain.

Its `securityMatcher` is `allOf(bearer-svcs_ header, anyOf(GET /auth, DELETE /auth/token,
/api/**))` — **the whole account API.**

It started as two routes. The extension is now a second full interface to the account rather than a
read-only companion, and widening route by route would have re-opened the same review once per
surface — connections, then sharing, then MCP tokens, then settings — until the list enumerated the
API having bought nothing.

What that costs: a stolen token is worth what a stolen session is. It reads plaintext access keys,
grants other accounts access to the user's storage, and mints MCP tokens. It is plain text in
`chrome.storage.local`, valid 30 days absolute, and revocable only by presenting it, so a lost
laptop cannot be cut off from another device. Accepted deliberately; shortening the lifetime, adding
refresh and revoke-all is separate work.

**The routes that mint a token stay outside the matcher.** It selects on the header being present,
so under `anyRequest().authenticated()` a client holding a dead token would have `POST
/auth/token/otp/request` 401'd before the controller ran, and could never sign in again. They are
outside `/api/**`, which is what keeps them anonymous — a matcher widened to bare "has a bearer
header" would claim them, and `ClientTokenE2ETest` pins that a revoked token can still ask for a new
one.

`ClientTokenScopeGuardTest` enumerates the routing table and fails if the matched set reaches any
other mapped route.

## The principal is a user id, and identity has to know that

`ClientTokenAuthentication.getPrincipal()` returns the `Long userId`, not the address:
`uq_users_email` is case-sensitive while lookups are case-insensitive, so an email principal can
resolve to a different account.

`AbstractAuthenticationToken.getName()` therefore answers `"42"`. `PrincipalEmail` has no branch for
this authentication and falls through to `getName()`, so before the widening `AuthService.getUser()`
would have handed `userService.getUserByEmail` a decimal string and thrown `NotAuthorizedException`
at every one of its call sites. The two original routes never noticed, because
`ClientTokenController` resolves by id and never calls `getUser()`. It now has a branch that does
the same.

`PrincipalFingerprint` reads through `PrincipalEmail` too, and deliberately keeps no such branch: it
is only ever taken while an OAuth2 authorization request is being built, on the catch-all chain,
where the authentication is never a client token. `ClientTokenScopeGuardTest` pins
`/oauth2/authorization/**` staying off the bearer chain, which is what keeps that true.

## Two traps a green build will not catch

**Compose the matcher as `allOf(header, anyOf(a, b))`.** Spring Security 7.1 has no varargs
`securityMatcher(RequestMatcher…)`; `allOf(header, a, b)` compiles and matches *nothing*.

**Use `PathPatternRequestMatcher`, never `request.getRequestURI()`.**
`server.servlet.context-path=/be` applies in production and in `application-e2e.properties` but
**not** in `src/test/resources/application.properties`, so a URI matcher matches `/auth` in every
unit test and never `/be/auth` in production — with the whole suite green.  `ClientTokenE2ETest` is
the only tier that catches it.

## Transactions

`ClientTokenService` is deliberately **not** `@Transactional` anywhere: its purge is `REQUIRES_NEW`,
and nesting that in a caller's transaction holds two pooled connections per call — a deadlock at
three concurrent callers against `maximum-pool-size=5`. Same reason as `LoginChallengeService` and
`McpTokenService.verify`.

## Why `/auth/token/otp/request` exists

The extension **cannot** call `/auth/otp/request`: that endpoint is deliberately CSRF-protected and
an extension build has no route to a CSRF token, so it would 403 forever.

Both `/auth/token/*` endpoints are CSRF-exempt (they plant nothing in the browser) and both delegate
to `LoginChallengeService`, which is the only thing keeping the OTP rate ceilings — a hand-rolled
handler drops every one of them silently.

## A testing trap this feature surfaced

**`SecurityMockMvcRequestPostProcessors.csrf()` mutates the shared test context and leaves it
mutated.** It swaps the context's `CookieCsrfTokenRepository` for a session-backed one, and
`@SpringBootTest` contexts are cached across classes — so after any test calls `csrf()`, every later
request in that context carries an `HttpSession`. `user()` does the same to the
`SecurityContextRepository`.

Harmless while nothing asserts on sessions, and lethal the moment something does: a
session-invariance assertion then fails against correct code, ordering-dependently.
`ClientTokenSessionInvarianceTest` uses `@DirtiesContext(BEFORE_CLASS)` and calls neither. A mutation
proof run in a poisoned context is worthless — it goes red without the mutation.

## OAuth sign-in: the backend runs the dance

The extension ships no client id and does no PKCE against the provider. It opens
`/be/oauth2/authorization/{provider}?client_callback=<url>&code_challenge=<S256>` inside
`chrome.identity.launchWebAuthFlow`; we complete the flow on our own registered callback and
redirect to `https://<extension-id>.chromiumapp.org/?code=…`, which Chrome intercepts. The
extension trades that code at `POST /auth/token/exchange` for a `svcs_` bearer.

The reason it works this way is GitHub: an OAuth app allows exactly **one** authorization callback
URL, and ours points at the web app. There is no second URL to give the extension.

### Why PKCE is mandatory rather than optional

The callback allowlist is per extension id, so every install of a published build shares one
callback URL. Nothing else binds an issued code to the browser that started the flow. So the
challenge is required at authorization time, the column is `NOT NULL`, and a flow that arrives
without a usable S256 challenge is refused before it starts — not completed and then discarded.

Both refusals (unallowlisted callback, missing challenge) answer `null` from the resolver, which the
authorization endpoint turns into a 404. Carrying on regardless, as the `redirect_uri` branch does
for an unsafe value, would authenticate someone and only then discover the result had nowhere to go.

### The redirect is built from configuration, never from the request

`ClientCallbacks.resolve` answers the **allowlist's own entry**, and both the resolver and the
success handler go through it. Matching is exact string equality: a prefix match accepts
`https://<id>.chromiumapp.org.evil.com/`. Nothing is appended to the result but `?code=`, whose
value is Base64URL output, or the constant `?error=sign_in_failed` when the user declines at the
provider or its answer is refused (`LoggingLoginFailureHandler`), so a waiting client can stop. A
callback that is not allowed gets neither: that URL would be built from input that just failed
validation.

It reads `app.chrome-extension.ids`, **not** the singular `app.chrome-extension.id`. That one gates
`AppConfiguration`'s credentialed `/**` CORS mapping, which production keeps off only by leaving it
blank; setting it to reach this allowlist would switch that mapping on as a side effect, and its
allowed-headers list has no `Authorization` anyway. Parsing the singular key as a list is worse
still: the origin literal becomes `chrome-extension://id1,id2`, matching nothing and silently
killing the connection-report mapping.

### The desktop app's callback

The desktop app opens the same address in the system browser (Google refuses embedded ones) and
listens on `http://127.0.0.1:<free port>/callback` for the redirect, as RFC 8252 describes. It needs
no setting: the address is always the user's own computer, so there is no id to allowlist. The
literal address is required, not `localhost`, which a hosts file can point elsewhere.

Another program on the computer could listen there, and a crafted link could send a victim's code to
a port of the attacker's choosing on the victim's own computer. PKCE is what makes that code
worthless to the first, and the second also has to be running on that computer to see it.

The browser is the user's own, so "The session the auth window borrows" applies as it stands.

### The session the auth window borrows

Measured 2026-08-30: `chrome.identity.launchWebAuthFlow` **shares the profile cookie jar**. So our
callback runs on whatever session the web app already had, and Spring's session strategy *migrates*
that session rather than creating one.

That leaves two failure modes pulling in opposite directions. Invalidate unconditionally and an
ordinary user signing in to the extension is signed out of the web app in the tab they were using.
Leave it alone and a sign-in as a different account silently takes the web app over as that account
— worse than a sign-out, and plausible, since the two can be different providers.

So the session survives **only** where it already belonged to the same person. The resolver records
who that was at flow start; the handler compares after.

Two details that make the comparison correct rather than approximately correct:

- It compares **addresses**, via `PrincipalEmail`, not `Authentication#getName()`. `getName()` is
  the provider's sub or login handle for OAuth2 principals and the address for email logins, so
  name-comparison would read one person signing in via GitHub and Google as two, and cost them
  their web session every time. `PrincipalEmail` is the single definition of that rule —
  `AuthService` uses it too, because two copies of it would drift.
- It travels as a **hash** (`PrincipalFingerprint`). The state passes through the identity provider,
  and the web session may be a different account with a different provider, which is not Google's
  business to learn during a GitHub sign-in.
- It lower-cases before hashing, because accounts resolve case-insensitively
  (`findFirstByEmailIgnoreCaseOrderByIdAsc`). Two spellings of one address are one account
  everywhere else in the app, so comparing them exact-case here would cost a user their web session
  whenever two providers disagreed about capitalisation. `Locale.ROOT`, or the same address
  fingerprints differently under a Turkish locale.

`endBorrowedSession` runs for **every** packaged-client state, before the callback and user checks
rather than after the code is minted. A refusal that returned early would leave the authenticated
session behind — the silent web-app login this whole rule exists to prevent.

The carried value is only as trustworthy as the state, which is fine here:
`HttpSessionOAuth2AuthorizationRequestRepository` rejects a state that does not match the stored
request.

Starting a flow does **not** touch the session's lifetime, and an earlier version of this feature
that shortened it was wrong to. Every attempt, abandoned or not, parks an
`OAuth2AuthorizationRequest` in a session that lives `server.servlet.session.timeout` — 14 days — at
an anonymous endpoint on a 512 MB instance. That is worth bounding, but the plain web login creates
exactly the same sessions at exactly the same endpoint, so shortening only the packaged flow's
mitigated half the surface. And it broke the other half: Spring's session-fixation strategy is
`changeSessionId`, which keeps the same session object, so a shortened interval survived onto a web
login performed in that browser afterwards and expired it in minutes instead of days. Bounding this
belongs in one place, across both entry points, and is tracked separately.

### The code, and why it is spent before it is checked

`client_auth_code` (V012) mirrors `client_access_token`: hash only, no FK, `VARCHAR(64)`, expiry
index for the purge. Lifetime is 60 seconds — it only has to survive a redirect.

Redemption claims the row with one conditional UPDATE **before** comparing the verifier, so a wrong
verifier still spends the code (OAuth 2.1's revoke-on-failed-exchange). That is the point of the
ordering, not atomicity — the UPDATE is atomic either side of the compare. Unknown, expired and
already-spent are one answer, since distinguishing them says which codes existed.

Spending a code on a failed exchange costs nothing in the flow this is built for, because Chrome
intercepts the `chromiumapp.org` navigation and the code goes straight to the extension.

That interception is a property of `launchWebAuthFlow`, **not** of the URL, and the case to think
about is not an attacker running the flow themselves — it is a victim lured into running it.
`/oauth2/authorization/**` is anonymous, so a crafted link naming the real allowlisted callback and
the *attacker's* challenge, opened top-level by someone whose provider consent already stands, can
complete with no interaction. A live code for the **victim's** account, bound to the attacker's
verifier, then lands in the victim's address bar on a host that does not resolve.

Every exfiltration path from there is closed: the callback is HTTPS-only, `*.chromiumapp.org` has no
DNS record, the response is cross-origin opaque, and `SameSite=Lax` keeps subresource variants
session-less. So this is residual risk rather than a vulnerability — but it is the shape of the
guarantee, and anything that later relaxes the allowlist, the challenge requirement or the code's
lifetime should be measured against this case rather than the easier one.

`ClientAuthCodeService` is **not** `@Transactional`, and `ClientTokenController` must not become so
either — the claim and the purge are both `REQUIRES_NEW`, and nesting one in a caller's transaction
holds two of the five pooled connections per call.

`POST /auth/token/exchange` carries `ExchangeAttemptLimiter`, an in-memory per-IP ceiling. It is a
cost bound, not a security control: guessing 32 random single-use bytes inside 60 seconds is not the
threat, repeatedly asking us to hash and look one up is. It fails **open** once its map is full of
live windows, because denying everyone at that point is the outage it exists to prevent. Its map is
capped and a saturating caller cannot grow it, and each entry holds its window's *end* so the sweep
that runs at the cap allocates nothing per entry.

### What the retired endpoints were

`POST /auth/google` and `/auth/github` implemented the client-side PKCE login this replaces. They
were CSRF-exempt *and* session-planting, and had no live caller — the web app uses the
`/oauth2/authorization/` redirect. Removing them from `csrfExemptUrls` also removes them from
`permitAll`, so they now answer 403 without a CSRF token and 401 with one; the test that pinned
their old 400 is repointed at that rather than deleted.
