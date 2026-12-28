# Assume-role connections — design notes

A role connection (`s3_connections.assume_role`, `role_arn`, `external_id`, `sts_endpoint`) uses
its stored key pair only to ask STS for a short-lived role session. The session signs every S3
request. A connection with `assume_role` off works as before.

The session machinery is not specific to roles. A connection's keys come from a `KeySource`, and
any keys that expire are renewed by `RenewingSession`. The federated connection plugs
in a source that trades a signed token for one user's keys.

## Rules that are load-bearing

**Key sources**

- `S3ClientProvider.KeySource` is where a connection's keys come from: `StoredKeyPair`, a role's
  `RoleSessionOpener#keysFor`, or a trade. `S3ClientProvider#keySourceOf` is the one place a saved
  connection's kind picks its source; a new kind adds its branch there.
- A source is part of the client cache key: equal sources share one client and its keys. Its
  fields must say exactly whose keys they are (for a trade, the user), and its `toString()` must
  not print a secret.
- `KeySource#open` is called once per client bundle and returns `ConnectionCredentials`, closed
  with the bundle. Keys that expire go through `RenewingSession`: give it a `SessionTrade` that
  returns fresh session keys, and pass its `forRequest` and `forLink` as the two providers.
- A transfer in the worker renews its keys between calls, so it never fails for keys that expired
  halfway (`ObjectMoverKeyRenewalTest`). A single call signs once, and its signature is checked
  when the call starts.

**Where the role is used**

- `RoleSessionOpener` is the only code that calls STS. A role changes the credentials and nothing
  else: same client, same presigners, same scoping.
- `createGeneralGateway` takes either the role or a `KeySource`. An overload with a key pair and
  no role would let a new caller ignore the role.
- Any other SDK client (CloudWatch) signs through `S3ClientProvider#credentialsFor`, never with the
  stored key pair.

**The ARN**

- On AWS a role needs an ARN; save and test refuse one without (`RoleArnRequired`). Signing with
  the key pair instead would silently skip the role.
- Off AWS, `AssumeRole` is sent without an ARN: MinIO then issues a session for the key's own user.
  Which providers need an ARN is the web app's rule (`roleArnRule`).

**Sessions**

- A session belongs to the client bundle that signs with it. It opens when the bundle is built and
  closes when the bundle is evicted. There is no second cache, which could close a session a client
  still uses.
- `ClientKey` includes the whole `AssumeRole`, session name too, so a pre-save test never shares a
  session with the saved connection.
- Sessions last an hour and renew when 30 minutes are left, in the background: the request that
  starts it signs with the current session, and callers that need STS at the same time share one
  call. A request waits for STS only when there is no session yet or less than a minute is left,
  which is also where an STS refusal reaches the user.
- After renewing a session, the next renewal waits a minute, so a failing STS, or one that issues
  sessions shorter than 30 minutes, is not asked by every request. Nothing runs between requests, so an idle
  connection never calls STS. The SDK provider either makes a request wait or renews on a timer,
  hence `RenewingSession`. It reads time from a `Clock`, so a test can cross the window.

**Presigned links**

- A link cannot outlive the session that signed it. `V2StorageGateway` caps every link at the
  session's remaining time, and `effectivePresignMinutes` reports the same cap.
  `LeasedClient#maxPresignMinutes` is abstract so no wrapper can drop it.
- Links are signed with `ConnectionCredentials#linkProvider`, which waits for a due renewal, so a
  link gets at least 30 minutes. While renewals are paused, it signs with the current session.
- Every API that returns a link reads its lifetime once from `effectivePresignMinutes`, signs
  the link for exactly that, and reports it. Reading after signing could report a renewed
  session's longer cap for a link the old one cut short. The gateway caps again at signing, so a
  link can end up to a minute sooner than reported, never later. Where it is reported: REST (`expirationMinutes` when shorter than asked; `expiresInMinutes`
  on upload links, relay links and multipart parts), MCP (`expiresInMinutes`) and public links.
  A link usually gets at least 30 minutes, but while renewals are paused, or for keys that last
  less, it gets what the keys have left, down to a minute. The web app asks again for a part whose URL
  failed.
- Check the request before reading a lifetime: reading it can wait on STS, and input only the
  caller can fix must stay a 400 (`S3Service` reads it after its own checks).

**STS endpoint**

- STS is called at the `stsEndpoint` the user set; otherwise at a custom endpoint's own address
  (where MinIO serves it); otherwise at AWS STS in `us-east-1`. A named AWS STS host signs for its
  own region.
- The STS client uses `GuardedHttp`, the same endpoint policy and the same timeouts as the S3 client.
  Save and test refuse an STS host the policy refuses (`InvalidStsEndpoint`).

**External ID**

- Plain configuration, stored and returned to the owner like the role ARN. AWS does not treat it
  as a secret, and `AssumeRole` is always signed with the owner's own key pair. Share recipients
  never see it, like every role field.

**Fields and errors**

- Each role field follows `bucketPath`'s rule: absent keeps the stored value, empty clears it (hence
  `Boolean assumeRole`).
- STS failures are marked `FailedService.STS`. `RoleSessionOpener.fieldOf` picks the form field
  for both the connection test and `StorageExceptionAdvice`:
  - `AccessDenied` → `AssumeRoleDenied`, and `ValidationError`/`MalformedPolicyDocument` →
    `InvalidRoleArn`, both on `roleArn`.
  - `InvalidClientTokenId` → `InvalidAccessKeyId`, so it lands on the access key field.
  - An STS that never answered keeps the usual no-answer code, on `stsEndpoint` only if the user
    set one. Off AWS with none set, STS is the storage endpoint, so the failure is the storage's
    (`serviceEndpoint`).
