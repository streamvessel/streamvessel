# Federated connections: making them, their keys, opening a bucket

How a provider's dedicated install gives a user a connection that stores no keys. What the row is, that
its user cannot change it, and what a server without this code does with it are in
`docs/design-notes/federated-connections.md`. Code, all in `ee/`: `provider/federation/`,
`FederatedKeys`, `TradedKeys`.

## The connection

- `FederatedConnectionService#findOrCreate(userId, issuer)` is the only code that creates one. The
  provider sign-in calls it. A second sign-in returns the same row; a lost race between two
  first sign-ins returns the winner's. Not inside a caller's transaction (`Propagation.NEVER`).
- Each sign-in sets the endpoint to the current `provider.storage-endpoint`, so a provider that
  moves its endpoint moves every connection as its user next signs in. Moving clears the learned
  region hints, as a user's own endpoint change does.
- `identity_issuer` is the issuer of the user's `user_identities` row. The endpoint is
  `provider.storage-endpoint`.
- Unscoped (`bucket_path` null). One connection per bucket would break server-side copies between
  the user's buckets, which need both ends on one connection (`TransferRunner` `sameConnection`).

## Federated keys

A federated connection's keys are traded for its user at the provider's STS.
Code, in `ee/`: `FederatedKeys`, `TradedKeys`, and in `provider/federation/` the
`WebIdentityTokenSource` with bridge mode's `SignerTokenSource`. In `src/`: `UserKeySigning`, and
`FederatedKeySource`, through which `S3ClientProvider` and logout reach the keys. Load-bearing:

- **Keys are cached per user, never shared.** `FederatedKeys` holds one renewing session per user,
  issuer and endpoint. Nothing else holds a user's keys.
- **One client per endpoint, keys supplied per request** (`ClientKey` with `UserKeysPerRequest`, and
  `UserKeySigning`), so rotating keys never churn the client cache. A link is capped at what the
  user's keys have left.
- **The trade goes only to `provider.storage-hosts`.** `TradedKeys` calls
  `AssumeRoleWithWebIdentity`, unsigned (the token is the proof), at the connection's endpoint,
  through `GuardedHttp.providerStorageOnlyClientBuilder`: any host not in that list is refused,
  public or not. The S3 client resolves through `providerStorageDnsResolver` (*Storage endpoints* in
  `docs/design-notes/secrets-and-storage.md`).
- **Every user trade carries an S3-only inline policy** (`TradedKeys.S3_ONLY_POLICY`). It
  keeps a policy that also grants admin actions off RustFS's admin API, and cannot add a right the
  token's policies lack.
- **One trade for every token.** `TradedKeys` trades a `Grant` (endpoint, session name, inline
  policy) and opens `RenewingSession`s on it: the users' keys (`FederatedKeys`) and bridge mode's
  lookup keys (`RustFsLookup`, no inline policy) both come from there. Its STS client makes no SDK
  retries and a failed trade is answered again for 5 seconds, so callers behind a dead STS fail at
  once. Each caller maps a failure to its own errors through `onRefusal`.
- **Every trade goes through the token source.** In bridge mode (A′) `SignerTokenSource` reads the
  user's RustFS name from `user_identities` by `(user_id, issuer)` on every trade, runs
  `FederatedAccessCheck`, then signs. A provider's login service (A) will be another
  `WebIdentityTokenSource`. With no source (no bridge mode, or no Enterprise features), there are no keys: 503
  `FederatedKeysUnavailable`.
- **Keys last 15 minutes**: the trade asks for `DurationSeconds=900`, RustFS's floor. RustFS clamps
  what is asked to 900–43200 seconds whatever the token's own expiry (`FederatedKeyTradeIT`
  pins it). They renew with 10 minutes left (`FederatedKeys.RENEWAL_WINDOW`), so an active user
  trades about every five minutes and a link lasts at least ten.
- **A refusal of who the user is drops their keys at once.** A trade refused with a
  `NoFederatedKeysException` (`FederatedSignInRequired`, `FederatedAccessRevoked`,
  `ProviderPolicyMissing`) removes the user's session, so the next request trades again and is
  refused, instead of using the old keys to their end. No link is signed with the old keys after
  such a refusal either. A refusal that clears on its own (RustFS unreachable) keeps them while
  they last.
- **`ExpiredToken` trades once more.** When the storage calls the keys expired (its clock ahead of
  ours), `UserKeySigning` drops exactly the keys that request was signed with
  (`RenewingSession#drop`) and sends the call again, once. Keys already replaced are kept, so a burst
  of such answers trades once. An upload whose body is spent is not sent again.
- **Clearing.** `FederatedKeys#forget(userId)` drops a user's keys in this process. Logout calls it
  (`OAuthSecurityConfig`). The background-access switch and user deletion must call it too.
  The worker is another process with its own cache; logging out does not stop background access.
- **A disabled user is cut off within 15 minutes of their last trade.** RustFS does not revoke
  keys it issued. Stream Vessel stops using them at the next renewal, at most five minutes after
  the trade; keys and links already handed out work until the keys expire.

Errors, each with its `errorCode`:

| Case | Answer |
|---|---|
| The user has no identity at the connection's issuer (bridge mode): only signing in through the console again fixes it | 409 `FederatedSignInRequired` |
| RustFS says the user is gone, disabled or holds no provider policy | 403 `FederatedAccessRevoked` (`FederatedRefusalAdvice`) |
| The token names a policy the provider no longer has: only its admin can fix it, never retried | 403 `ProviderPolicyMissing` |
| The STS refused the token otherwise | its own status and code, as any provider answer (`StorageExceptionAdvice`) |
| The STS never answered | 502 `StorageUnreachable` (or `UnknownHost`, `StorageTlsFailed`) |
| This install has no token source | 503 `FederatedKeysUnavailable` |

A refusal is raised while a request is signed, and reaches the advice as itself: the SDK does not
wrap an exception its credentials provider throws.

## Resolving a bucket from the provider's console

- The provider's console sends a bucket click to the web app's `/open?bucket=&prefix=`, which asks
  `POST /api/s3/connections/federated/resolve {bucket, prefix}` for `{connectionId}` and opens the
  explorer there. Only a dedicated install serves it; elsewhere it is a 404 before Spring Security
  (`DedicatedInstallConfiguration`).
- The bucket name is checked first (`BucketName`, S3's naming rule): blank, missing or invalid is a
  **400** `InvalidBucketName` before any lookup or storage call.
- The connection is the user's federated one (`FederatedConnectionService#findForUser`). None (the
  user did not sign in through the provider) is a **404** `NoFederatedConnection`. A user with
  several (one per issuer) gets the first by issuer; an install with two identity providers needs
  the session's issuer here instead.
- The provider decides whether the bucket opens: a one-key listing of the link's folder through the
  connection's own gateway, with the user's keys, as every bucket call is. The folder, not the
  bucket root: a per-user policy (policy variables) may let a user list only their own folder in a
  shared bucket, so a root listing would refuse a link the explorer can open. A listing, not
  `HeadBucket`: a HEAD refusal has no body, so it carries no code or message, and a wrong signing
  region on it cannot be corrected.
- The provider's `NoSuchBucket` is **404** `NoSuchBucket`, its `AccessDenied` **403**
  `AccessDenied`, both coded with `connectionId` and `provider {status, message}`
  (`StorageException#isNoSuchBucket`/`#isAccessDenied`: a code outranks the status, and a refused
  key trade is never a denial). A provider that denies before it checks existence answers 403 for a
  bucket that does not exist; the web app shows what the provider said. Any other code
  (`InvalidAccessKeyId`), a refusal from the key trade (STS) or for the signing region, and every
  other failure are mapped by `StorageExceptionAdvice`.
- `prefix` is optional (null or empty is the bucket root) and is not validated: any string is a
  valid S3 key prefix. It is listed exactly as the explorer lists it (`GET /api/s3/list/page?path=`:
  trailing `/` added, delimiter `/`), so resolve and the explorer's first page agree. A folder that
  does not exist yet resolves, and the explorer shows it empty. A leading `/` names a different key,
  so the web app strips it.
