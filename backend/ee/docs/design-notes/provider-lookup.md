# RustFS lookup (bridge mode, A′)

Before each bridge-mode trade Stream Vessel reads the user from RustFS: whether they may
still have keys, and which policies the token names. Code, all in `ee/`: `provider/lookup/`, which reads users
only through `ProviderUserLookup`; RustFS's implementation (`RustFsLookup`) is in
`provider/rustfs/lookup/`.

## Rules that are load-bearing

- **No stored key.** The lookup signs a token for Stream Vessel itself (`sub: stream-vessel`)
  naming the read-only lookup policy (`provider.bridge.lookup.policy`, default `lookup-only`),
  trades it at RustFS's STS through `TradedKeys`, as a user's keys are traded, and reads with the
  temporary keys (15 minutes, renewed 2 minutes before they end). A refused call is retried once
  with fresh keys. A failed trade is answered again for 5 seconds, and the STS client has no SDK
  retries, so callers waiting behind it fail fast while RustFS is down. A trade failure becomes a
  `ProviderLookupFailedException` (`RustFsLookup#lookupFailure`), so the codes below hold.
- **The lookup policy allows only reading users and groups**: `admin:ListUsers`, `admin:GetUser`,
  `admin:ListGroups`, `admin:GetGroup`. `LookupWithTradedKeysIT` shows such keys are refused every
  change.
- **The admin client is built from `GuardedHttp.providerStorageClientBuilder`**: the hosts in
  `provider.storage-hosts` on any address, every other host only on a public one. The trade goes
  only to a host in `provider.storage-hosts`, so RustFS's host must be listed there.
- **Call `FederatedAccessCheck#check(username)` before every trade**, user request or background
  job. It reads RustFS each time and caches nothing.
- **The token names policies only, never groups.** RustFS also reads each group name as a policy
  name, so a group called `consoleAdmin` would grant the built-in `consoleAdmin`. The check
  resolves the user's enabled groups to their policies itself.
- **An answer RustFS did not mean is a failed lookup, never an empty one.** A body of the wrong
  JSON shape, a body over 4 MB, or a 404 that is not RustFS's `NoSuchResource` fails the lookup.
- **`stream-vessel` is the lookup's subject.** The pickup must refuse a RustFS user of that
  name, so logs never mix the two.

## API for the trade

```java
TradePermit FederatedAccessCheck.check(String username)
```

- `username`: the user's RustFS name, the `subject` of their `user_identities` row.
- Returns `TradePermit(username, policies)`: the policies attached to the user directly and
  through each enabled group, as RustFS names them, sorted. Hand them to the signer as they are.
- Throws, each mapped by `FederatedRefusalAdvice`:

| Exception | Status | `errorCode` | When |
|---|---|---|---|
| `FederatedAccessRevokedException` | 403 | `FederatedAccessRevoked` | user gone (or the root user, unless the install names it), disabled, or no policy; `getReason()` says which |
| `ProviderLookupFailedException`, `LOOKUP_REFUSED` | 403 | `ProviderLookupRefused` | RustFS refused the lookup's trade with a 4xx (for example the lookup policy is missing) or its calls with 401/403 |
| `ProviderLookupFailedException`, `ENDPOINT_NOT_ALLOWED` | 403 | `ProviderLookupEndpointNotAllowed` | RustFS's host is not in `provider.storage-hosts` (the trade), or is on a private address not listed there (the admin calls) |
| `ProviderLookupFailedException`, `NO_ANSWER` | 502 | `StorageUnreachable` / `UnknownHost` / `StorageTlsFailed` | RustFS did not answer; `getClientCause()` picks the code, as for any storage call |
| `ProviderLookupFailedException`, `UNEXPECTED_ANSWER` | 502 | `ProviderLookupFailed` | RustFS answered something the lookup does not understand, or failed with a 5xx |

A refusal only the provider's admin can lift is a 4xx: the web app retries every 5xx.

## RustFS has no stable user id

For RustFS 1.0.6 (the pinned version): RustFS keys a user only by its name, the access key.
`user-info` and `list-users` answer `status`, `policyName`, `memberOf` and `updatedAt`, nothing
else. A user deleted and created again under the same name is indistinguishable from the first
(`FederatedAccessCheckIT.rustFsGivesAUserNoIdBeyondItsName`).

So for the console sign-in:

- The identity is `(issuer, subject)` = (`ProviderUserLookup#identityIssuer()`, the RustFS username).
  The issuer is `provider.bridge.lookup.endpoint` as written, without a trailing slash. The sign-in must
  register identities with exactly this issuer, or the report below finds none. Changing the
  endpoint's spelling (scheme, port, case) orphans every identity.
- **`GoneUserReport`** runs every `provider.bridge.lookup.check-interval` in both roles, off the
  `@Scheduled` thread (`LookupScanRunner`), which the transfer worker's polls share. It reports
  every bridge-mode `user_identities` subject with no RustFS user: a warning naming them, and the
  `provider.lookup.gone_users` gauge, which is not a number until a report succeeds and after one
  fails. Retiring those rows and stopping their jobs is a follow-up.
- **RustFS lists no root user.** When `provider.bridge.root.username` names root, `RustFsLookup`
  reports it as an enabled user holding `provider.bridge.root.policy` once RustFS answers it has no
  such user (`console-session-pickup.md`, *The root account*).
- RustFS answers `user-info` for a service account or temporary key with a 500, so such a name
  reads as a failed lookup (502), not a revoked user. The sign-in must register only RustFS users.

## Admin API used

RustFS's own `/rustfs/admin/v3`, SigV4 (service `s3`) with the temporary keys, plain JSON:

- `GET /user-info?accessKey=` → `{status, policyName, memberOf, updatedAt}`. `policyName` is one
  comma-separated string of the user's direct policies. 404 `NoSuchResource` for no such user,
  the root user included (the lookup then reports root itself when the install names it).
- `GET /group?group=` → `{name, status, members, policy}`, `policy` comma-separated.
- `GET /list-users` → `{name: user-info}`, without service accounts and temporary keys.
