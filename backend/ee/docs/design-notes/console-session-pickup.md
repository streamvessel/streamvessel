# Console session pickup (bridge mode, A′)

How a user of a provider's console signs in to its Stream Vessel without typing anything: Stream
Vessel picks up the console's session once, asks RustFS whose it is, and signs that user in.
Then the console watcher keeps Stream Vessel on the console's user: when someone else signs in to the
console, or signs out, the web app signs out too.
Code, all in `ee/`: `provider/pickup/`; RustFS's side (`RustFsConsoleSessionOwnerCheck`, `ConsoleAccountLookup`,
`WholeConsoleSessionCheck`) is in `provider/rustfs/pickup/`. The pickup page and the watcher are the provider's:
they are installed on the console's origin with the setup kit.

## Rules that are load-bearing

- **Two paths, one chain of their own** (`ConsoleSessionPickupSecurityConfig`): `GET
  /auth/console/start` and `/auth/console/pickup`. That chain has no CSRF token and no CORS, and
  matches nothing else; every other path keeps the catch-all chain's CSRF. Built only in bridge mode
  on the server role.
- **The pickup is a top-level form POST, not a `fetch`** (see *Transport*). No CORS rule is added
  for the console's origin.
- **The state stands in for the CSRF token.** `start` keeps a one-time state (32 random bytes) in
  the browser's pre-login session: only its SHA-256 and its expiry (`state-lifetime`, default 5m).
  `pickup` removes it before reading any other field and before comparing, so a wrong, reused,
  expired, missing or other-session state is refused, and a wrong guess or a bad form uses the state
  up. Starting again replaces it.
- **`Origin` must equal the pickup page's origin**, exactly; a missing `Origin` is refused. The
  origin comes from `provider.bridge.sign-in.pickup-page`, never from the request.
- **A new session id on sign-in.** The pre-login session is invalidated and a new one created
  before the user is bound to it. A session cookie planted by a sibling host never signs in.
- **POST only, form only, small.** A query string is refused (the servlet would merge it into the
  form). The body must be `application/x-www-form-urlencoded` with a length of at most 16 KiB,
  checked before any field is read. Each field must appear exactly once.
- **The session is used once and dropped.** It signs one `GET /rustfs/admin/v3/account/info` and is
  never stored, logged, echoed or put in an exception message. Nothing RustFS answers to that call
  is logged either: an S3 error body can name the access key. Logs name the refusal and, at most,
  the RustFS username. `ConsoleSessionPickupTest` checks the logs and every redirect. The one thing
  kept is the SHA-256 of its access key id (`ConsoleFingerprint`), in the Stream Vessel session: it
  tells console sessions apart and cannot sign anyone in.
- **Stream Vessel follows the console's user** (see *The console watcher*). `GET /auth` returns
  the session's `consoleFingerprint`; the web app compares it with the watcher's and logs out on a
  mismatch, on "nobody", or when the watcher does not answer. Only the browser can see a console
  sign-out: RustFS is not told, and the console's keys keep working to their end.
- **A session that ends drops its user's cached keys** (`FederatedKeys#forget`). Spring Session
  JDBC, which production uses, tells no servlet listener, so logout, the console session's end
  (`ConsoleSessionEndFilter`) and a sign-in as someone else (the pickup) forget the keys themselves.
  `FederatedKeysSessionListener` adds Tomcat's idle timeout. A JDBC session that expires idle
  leaves the keys to `FederatedKeys`' own one-hour idle drop.
- **Only a whole console session signs in** (`NotAConsoleSession`). Keys without a session token
  are refused before RustFS is asked. RustFS must call the keys temporary (`identity_type` `sts`,
  `ConsoleAccountLookup`): it ignores a token sent with a service account's or a user's own keys,
  so a made-up token naming the user would otherwise pass with a service account's key
  (`ConsoleSessionPickupIT`). For temporary keys RustFS checks the token, so its claims can be
  believed: it must name the same user (`parent`), carry no policy of its own (`sessionPolicy`) and
  name its end (`exp`) (`WholeConsoleSessionCheck`). An AssumeRole key narrowed by an inline policy
  would otherwise sign in with the user's full rights. `accountinfo`'s `policy` cannot tell: RustFS
  reports the user's whole policy for a narrowed key too.
- **Sign-in refuses what the trade refuses.** The account RustFS names must be listed by RustFS
  (`RustFsConsoleSessionOwnerCheck`, over `RustFsLookup#userNames`, which lists no service account or temporary key, and root only when the install names it), checked
  first because RustFS answers a service account's `user-info` with a 500. It must not be
  `stream-vessel`, the lookup's own subject. Then `FederatedAccessCheck#check` must pass: enabled,
  with at least one policy, directly or through an enabled group. Only then is the account found or
  registered by `(ProviderUserLookup#identityIssuer, username)` (`UserIdentityService#findOrRegister`)
  and its federated connection made (`FederatedConnectionService#findOrCreate`).
- **Root signs in only when the install names it** (see *The root account*).
- **The Stream Vessel session ends no later than the console session.** The end is the earliest of
  the page's `expiration`, the `exp` in the token RustFS verified, and twelve hours from now (the
  most RustFS grants a console session; `RustFsConsoleSessionOwnerCheck`). The page's value alone could be moved later. `ConsoleSessionEndFilter`, a filter ahead of Spring
  Security, signs the session out at that end even while it is in use, and the session's idle limit
  is cut to the time left, so the store drops it too.
- **Every answer is a redirect**, an unexpected failure too (`ProviderUnavailable`, logged by class only) (no-store, `Referrer-Policy: no-referrer`). `start` answers 302 to
  the pickup page with the state in the fragment. `pickup` answers 303 to the web app's
  after-sign-in page, `app.front-end.app-path`, as a Google or GitHub sign-in does; it returns the
  user to the link they opened. A refusal answers 303 to the web app's sign-in page, as a failed
  Google or GitHub sign-in does: `/login?error=sign_in_failed&signInError=<code>`. A console session that has ended (its expiry has passed, or
  `account/info` answers 400, 401 or 403) goes instead to the console's own sign-in,
  `provider.branding.console-url`, so the user signs in there and their next bucket click starts a
  new pickup. No URL is ever taken from the request.
- **A per-address limit** (`PickupAttemptLimiter`, 20 a minute, per instance) on both paths, since a
  pickup costs RustFS calls.

## Flow

1. The web app's `/open`, signed out, keeps the link and goes to the console sign-in page, which sends the
   browser to `/be/auth/console/start` (the web app's `CONSOLE_SIGN_IN_START`).
2. `start` keeps the state in the pre-login session and answers 302 to
   `<pickup-page>#state=<state>`. The fragment never reaches a server log or a `Referer`.
3. The pickup page, on the console's origin, reads `localStorage["auth.credentials"]` and the
   state, and form-POSTs to `/be/auth/console/pickup`. The session cookie is `SameSite=Lax`, which a
   browser sends on this POST only because the console and Stream Vessel share a registrable domain
   (`console.provider.com`, `files.provider.com`).
4. `pickup` checks the limit, `Origin`, the form and the state; asks RustFS whose session it is;
   refuses what the trade check refuses; signs the user in on a new session id; answers 303 to
   the web app's after-sign-in page, which returns to `/open` and the link the user clicked.

## Contract for the pickup page

- Served on the console's origin, at the URL set in `provider.bridge.sign-in.pickup-page`
  (`PROVIDER_BRIDGE_SIGN_IN_PICKUP_PAGE`): an absolute http(s) URL with no query, fragment or user
  info. The provider serves it, beside the bucket-click redirect.
- Its pickup URL is fixed in the page: Stream Vessel's base, then `/be/auth/console/pickup`. It
  never takes a URL from its query or fragment; the fragment carries only `state`.
- It reads `auth.credentials`. If it is missing, unparsable, lacks a field or has expired, it does
  not post; it sends the user to the console's sign-in.
- It posts a form (`method="post"`, `application/x-www-form-urlencoded`) with exactly these fields:
  `state`, `accessKeyId`, `secretAccessKey`, `sessionToken`, `expiration` (ISO-8601, as the console
  stores it). It clears the fragment from the address bar before posting.
- The web app's sign-in page reads `signInError` beside `error=sign_in_failed` and shows it
  instead of starting a sign-in again:
  `SignInExpired`, `WrongOrigin`, `BadPickupRequest`, `TooManyAttempts`, `NotAConsoleSession`,
  `NotAConsoleUser`, `FederatedAccessRevoked`, `ProviderUnavailable`, and
  `ConsoleSessionRefused` only when the install sets no `provider.branding.console-url`.

## The console watcher

A hidden page on the console's origin, at `provider.bridge.sign-in.watcher-page`
(`PROVIDER_BRIDGE_SIGN_IN_WATCHER_PAGE`), which the install config reports to the web app as
`signIn.consoleWatcher`. The web app loads it in a hidden iframe. Only a page on the console's
origin can read the console's session, and the console and Stream Vessel share a registrable
domain, so the browser lets the framed page read the console's storage.

- It reads `localStorage["auth.credentials"]` and posts the web app only
  `{consoleFingerprint}`: the SHA-256 of `AccessKeyId` in lower-case hex, or `none` when there is no
  live console session. It never posts a key, secret or token.
- It posts with `postMessage` to Stream Vessel's origin, fixed in the page, on load, on every
  `storage` event for that key (a sign-in or sign-out in any other tab) and when the web app asks.
- It is served with `frame-ancestors` naming only Stream Vessel's origin. The pickup page keeps
  `frame-ancestors 'none'`.
- The web app accepts messages only from the watcher's origin. A missing answer counts as
  `none`: blocking the watcher signs the user out rather than keeping an old session.

Tested by hand against the RustFS 1.0.6 console on two HTTPS hosts under one parent domain,
in Chromium, Firefox and WebKit: the watcher answers `none` before sign-in, hears a console sign-in
and sign-out in another tab at once, and reports the current session after a reload.

## Transport: a form POST, not a credentialed fetch

Both need the pickup exempt from the cookie CSRF check: the page runs on the console's origin and
cannot read this install's `XSRF-TOKEN` cookie. The state and the `Origin` check replace it. A
`fetch` with credentials would also need a CORS rule allowing the console's exact origin with
credentials; today only the extension's origin has one (`AppConfiguration`). That rule would let
script on the console's origin read Stream Vessel's answers.

A form POST needs no CORS rule at all, so it opens nothing beyond the exemption. The browser
navigates with it and follows the 303, so the session cookie is set on a first-party response and
the page never handles an answer. The cost is that errors come back as a redirect with
`signInError`, which the web app shows. So: form POST, with its own chain matching only these
paths.

The extension's CORS mapping (`/**`, when `app.chrome-extension.id` is set) also covers these
paths, as it covers every path. It grants that origin nothing here: the pickup refuses any
`Origin` but the console's.

## The console session (RustFS 1.0.6, console v0.1.41)

Read from the console bundle embedded in the pinned RustFS image, and pinned by
`ConsoleSessionPickupIT`:

- Key Login calls `AssumeRole` with the user's own access and secret key, `RoleSessionName`
  `console`, `RoleArn` `arn:aws:iam::*:role/Admin`, and `DurationSeconds` from the console's config
  or 43200: twelve hours.
- It keeps `{AccessKeyId, SecretAccessKey, SessionToken, Expiration}` in
  `localStorage["auth.credentials"]` (`Expiration` an ISO-8601 string), never the user's secret
  key. The console treats the session as ended once `Expiration` has passed.
- The console reads an `auth.permanent` key with a long-term key pair but never writes it in this
  version. The page must not read it.
- An OpenID console user has `auth.oidcSession` beside temporary keys; RustFS does not list such a
  user, so the pickup refuses them (`NotAConsoleUser`).
- RustFS's session token is a JWT whose claims are `parent` (the user) and `exp`. A key made by
  `AssumeRole` with an inline policy also carries `sessionPolicy`, that policy in base64; a console
  session never does.
- RustFS refuses `AssumeRole` to a service account and to a user with no policy (403), so neither
  can hold a console session.
- The console asks `GET /rustfs/admin/v3/accountinfo` and `/account/info` for every user.
  `accountinfo` names the user in `account_name` (snake case, unlike MinIO's `AccountName`).
  `account/info` names them in `access_key`, the temporary key in `session_access_key`, and says
  what kind of keys signed the call (`identity_type`: `root`, `iam`, `sts` or `service-account`).
- RustFS accepts any token sent with a service account's own keys, and refuses a made-up one sent
  with a user's own keys.
- Signing out of the console (Key Login) only clears `auth.credentials`, `auth.isAdmin` and
  `auth.oidcSession` in `localStorage`. RustFS is not told: the keys still work until `Expiration`.
  Only an OpenID console user's sign-out calls RustFS.

## The root account

RustFS's root is not a user. It is a key pair set when RustFS starts: `RUSTFS_ACCESS_KEY` is
root's name and `RUSTFS_SECRET_KEY` its password. RustFS lists no root user, answers "no such
user" for its name, and gives it no policy: it allows every request root's own keys sign. Root's
console session is `AssumeRole` with those keys, so its temporary keys act as root, and
`account/info` and the token's `parent` name root by its access key.

Stream Vessel never has root's secret. It trades a token it signs (`AssumeRoleWithWebIdentity`), and
RustFS gives those keys only the policies the token names. So when the install sets
`provider.bridge.root.username` to root's name, and RustFS has no user by that name, `RustFsLookup`
reports root as an enabled user holding the one policy `provider.bridge.root.policy` (default `readwrite`, RustFS's built-in `s3:*`
policy), without asking RustFS. The pickup, the check before each trade and the gone-user report
then treat root like any user. Every console-session check still holds. Root's keys carry its name
as their subject only: no admin API, no rights beyond that policy (`TradedKeyRightsIT`).

What it costs:

- RustFS cannot disable root, so nothing in RustFS stops root's trades. The setting is the only
  switch: unset, root's next trade is refused as a gone user (403 `FederatedAccessRevoked`) and the
  report lists it.
- Keep the setting equal to `RUSTFS_ACCESS_KEY`. Nothing tells Stream Vessel when root's key
  changes: a stale name keeps the old root identity's MCP tokens, public links and automations
  trading until the setting is changed. A name RustFS lists as a user is that user, never root.
- A service account root owns cannot pose as root's console session: RustFS refuses it
  `AssumeRole`, or the pickup refuses what it gets (`ConsoleSessionPickupIT`).
- As for every user, root's MCP tokens, public links and automations keep trading after root signs
  out of the console.

## Trade-offs left open

- **Login CSRF from the console's own origin.** A script on the console's origin could post its
  own console session with a state it got by starting a sign-in in the victim's browser. Only the
  console's origin passes the `Origin` check, so this needs script there already.
- **Copied console keys outlive a console sign-out.** RustFS does not revoke them, so whoever
  copied them can use them at RustFS until they expire (12 hours at most). Stream Vessel's own
  session ends at the sign-out (the watcher); RustFS's keys are RustFS's.
- **A recreated username** reaches the old account until the gone-user report retires its
  `user_identities` row (`provider-lookup.md`): RustFS 1.0.6 has no stable user id.
