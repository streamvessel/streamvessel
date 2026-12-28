# Secrets, encryption and storage metadata — design notes

Rules first — what a change must not break. The sections after them carry the argument.

## Rules that are load-bearing

`ConnectionSecrets` is the only place that decrypts a saved connection's secret. A
secret that will not decrypt is a **409** with `errorCode: SecretKeyUnreadable`, never a 500.

Because it is the only such place, it is also **the single refusal of a connection whose connector
is not S3** — one guard covering listing buckets, setting bucket CORS, every REST object operation,
every MCP object operation and the transfer worker. That refusal is a **400** naming the connector
found, deliberately not the 409 above: an unguarded non-S3 row decrypts a null and reaches the 409
handler, so the two would be indistinguishable by status and actively misleading by content. Any
new path that builds a storage client must take its secret from here; one that assembles a client
another way silently reopens all five. Four guards sit outside it, each for a reason the chokepoint
cannot cover: the connection test can take a secret straight from the request, `getConnectionBuckets`
answers a scoped connection out of its own `bucket_path` without building a client at all, sharing
grants over buckets a connector without them does not have, and a transfer refuses either end before
a job exists. The connection *update* path refuses the row outright rather than field by field,
since it writes every credential field and can fire a CORS reconcile. Both
decrypt branches must classify failure **identically** (each catches `RuntimeException`) — a narrower
catch on one side means the same damaged row answers 409 as legacy hex and 500 as a `v2:` envelope.
A federated connection (`docs/design-notes/federated-connections.md`) stores no secret. Its keys
are traded for its user (`FederatedKeySource`), so `S3ClientProvider` never asks the chokepoint
for them; a path that does is refused with a 503 `FederatedKeysUnavailable`.
`EnvironmentPostProcessor` registration MUST use `META-INF/spring.factories`, not `.imports` files
(Spring Boot 3.4+ only uses `.imports` for auto-configuration).

`S3ClientProvider` caches the `S3Client`/`S3Presigner` pair it builds and reuses it across calls,
never rebuilds one per request or per job. The cache key (`S3ClientProvider.ClientKey`) is
where the keys come from (`KeySource`: the decrypted access key and secret key, or those plus the
role they assume), the service endpoint and `ClientTimeouts` — everything that
changes what the built client actually is — plus, on an AWS endpoint only, the region the
connection chose (see "Signing regions on a custom endpoint"). It is deliberately not the
connection row: a client built from identical credentials and endpoint is interchangeable regardless of which row named it,
and keying on the row instead would only mean building more clients for configurations that are
actually the same. Getting this key too narrow — dropping the secret key, say — lets one
connection's request reuse another's credentials; that is a security bug, not a performance one.
`longRunningCallTimeouts` is deliberately excluded: it is applied per request inside
`V2StorageGateway`, never baked into the client, so a fresh, cheap `V2StorageGateway` wrapper is
built from the cached bundle on every call, while scoping (`ScopedStorageGateway`) is decided fresh
per call from the connection's current `bucketPath` and is never cached either — so a scoped and an
unscoped connection sharing credentials correctly share the underlying client while neither can be
handed the other's wrapper.

**A client is leased, not pinned, so eviction can never close one a call has in flight.**
`V2StorageGateway` holds no `S3Client` field of its own — it holds a `ClientLeaser` and leases a
fresh `LeasedClient` for every call (`V2StorageGateway#translated`), releasing it the moment that
call returns. `BoundedCloseableCache` reference-counts each entry: an entry with an outstanding
lease is marked doomed rather than closed on eviction or shutdown, and is only actually closed once
its last lease releases. This is what makes a bounded, actively-evicting cache safe to put behind a
long-running job: `TransferRunner` builds its two gateways once and holds them for the whole job,
sometimes hours, but never holds a *client* for longer than one call, so an eviction mid-job costs
at most a rebuilt client on the next call, never a socket closed under an upload already in flight.
The one exception is a streamed read (`getObject`/`getObjectRange`): the lease is held past the
initiating call because the body is read afterward, and is released only when the returned
`StoredObjectContent` is closed or aborted. The cache is bounded (`BoundedCloseableCache`, LRU,
sized in `S3ClientProvider.MAX_CACHED_CLIENTS` to what a worker or API instance actually needs, not
to how many connections a user could have) rather than unbounded, and closes everything on
`@PreDestroy` — an outstanding lease at shutdown still gates that close the same way eviction does.
A rotated secret or a deleted connection needs no explicit invalidation: the row simply stops being
asked for under its old key, and the stale entry ages out under the same bound as anything else.

**Cost of caching: the decrypted secret now lives in a `ClientKey` in memory for as long as its
entry survives in the bounded cache**, not just for the moment a client was being built. This is a
real, if modest, widening of the window a plaintext secret is resident in the process — bounded by
`MAX_CACHED_CLIENTS` and by the same LRU pressure that reclaims any other entry, not indefinite, and
no wider than the window the `S3Client` itself already held the same credentials for, since closing
was never prompt before this change either.

### Signing regions on a custom endpoint

A custom endpoint's signing region is chosen in this order: the region the user chose for the
connection (`s3_connections.region`, V033), the region the bucket was learned to need, the one the
connection's `ListBuckets` was learned to need, the one the endpoint's host names
(`EndpointRegions`), else us-east-1. Most providers accept any region. Some refuse a wrong
one and name the right one (RunPod's `eu-cz-1` sends a 401 `AccessDenied` reading "the region
'us-east-1' is wrong; expecting 'eu-cz-1'"); Oracle and Synology C2 refuse us-east-1 without naming
it, so for them the host is the only source. One connection's buckets can live in different
regions. **The provider's refusal is the only authority, and it corrects only a region nobody
chose**: every request on such a client goes through `RegionCorrectingS3Client`, which retries such a refusal once in the region it names (`WrongRegion`,
which accepts only a plain region name) and remembers it in `RegionHints`, per bucket plus a
`service` entry for `ListBuckets`. An AWS endpoint's region is never overridden (the SDK follows
AWS's own redirects); a refusal that is not corrected reaches `StorageExceptionAdvice` as a 422
`WrongRegion` naming the region wanted, on field `region`.

- **A chosen region is signed for on every request and never corrected.** It outranks every
  hint, `ListBuckets` and presigned URLs included; no `GetBucketLocation` is sent to find a
  region first, nothing is learned into `RegionHints`, and a refusal of it is the 422 above, so
  the user sees which region the provider wants. The hints are kept while a region is chosen:
  they are not read, and they apply again if the choice is removed. It is held to the same plain
  region rule as a learned one (`PlainRegion`); anything else is a 400 on field `region`. The
  connection test probes with the region in the request, or the stored one when the request
  sends none, as it does `bucketPath`.
- **A chosen region is set per lease on a custom endpoint, and is the client's own on AWS.** On a
  custom endpoint `S3ClientProvider` hands the lease out through
  `RegionCorrectingS3Client.signingFor`, so connections that share credentials but choose
  different regions still share one cached client. On AWS (blank endpoint or `*.amazonaws.com`) it
  is the client's home region in place of the one the endpoint names or us-east-1, so it is part
  of the `ClientKey` there; the SDK still follows AWS's redirects, presigned URLs still use the
  bucket's own region found by `GetBucketLocation`, and the chosen region is only the guess when
  that cannot be found. It is also where a new bucket goes when the request names none.
- **`EndpointRegions` is code, not configuration.** Each entry is a host grammar whose result ends
  up in a signature, and a provider is added with a test of its real hosts, not tuned per
  deployment. It mirrors the frontend's `endpointRegion` (`packages/s3-endpoint-kit`), and the two
  keep identical host cases, so a provider added to one side only is a case the other fails.
- **A saved connection's hints live in `s3_connections.region_hints` (V031)**, so the server and
  the worker learn a region once between them and a restart keeps it. Only the repository's jsonb
  merges write the column (the entity maps it read-only), so a connection save or a learn for
  another bucket cannot lose one. They are cleared when the endpoint or access key changes.
- **A hint write is its own transaction, unless it is learned inside a write transaction; then it
  is saved after that commits, all of them in one transaction** (`ConnectionRegionHints`). Its own, because listings run in
  read-only transactions. After the commit, because the caller may hold the row (a connection
  save, whose CORS pass learns regions on other threads) or have just inserted it, and a write of
  its own would wait on it or miss it. The choice is made on the thread that builds the gateway,
  since a parallel stream's threads carry no transaction state. Any other wait for the row is
  bounded (`SET LOCAL lock_timeout = '1s'`): a write that gives up is logged and learned again on
  a later call; `SKIP LOCKED` would instead drop two learns for different buckets at once. An
  endpoint or access-key change clears the row's hints whether or not the copy being saved read
  any, since a concurrent request may have learned one since; and a learn is written only while the
  row still names the endpoint and access key it was learned on, so a request still running on the
  old ones cannot write their region onto the new account.
- **The correction is the client, not the gateway's call sites.** `RegionCorrectingS3Client`
  extends the SDK's `DelegatingS3Client` and overrides `invokeOperation`, the interception point
  the SDK's own cross-region client uses: it reads each request's bucket (`Bucket`, or a copy's
  `DestinationBucket`), so every operation, paginator and streamed read is covered and a call
  added to the gateway later cannot forget it. `S3ClientProvider` wraps a custom endpoint's lease
  in it (`RegionCorrectingS3Client.correcting`), where it holds both the cached client and the
  connection's hints; an AWS lease is handed out as it is.
- **The region is set per request, on the shared client** (a request-level `SdkPlugin`), never by
  building a client per region: the cached client is keyed on credentials, not on the
  connection, and each one is a whole connection pool. A request signed for the client's own
  region is sent untouched.
- **A call that cannot be retried finds the region first**: a presigned URL fails in the browser,
  not here, and a streamed upload has spent its stream. Both send `GetBucketLocation` first when
  the bucket has no hint of its own (a GET, because a HEAD's refusal carries no message). Its
  answer and its being accepted are each only a candidate: on AWS and its imitators this call is
  accepted in any region, so acceptance proves nothing about the bucket's other calls, while some
  providers answer with what is no signing region (Ceph a zonegroup name, R2 a location hint). So
  an answer (empty and `US` read as us-east-1, `EU` as eu-west-1) that agrees with the guess is
  learned at no further cost; one that differs is tried on a `ListObjectsV2` with `max-keys=0`
  and learned if it gets past the signature check (accepted, or an `AccessDenied` naming no region,
  which is how a key that may list only a prefix is answered; no provider refuses a wrong signing
  region that way), or the region that call's refusal names is learned; otherwise the
  guess the probe was accepted under is only assumed for that gateway, never stored, since that
  acceptance proves nothing. A refusal of the probe naming the region is
  learned; after one that names none (an unimplemented call, a key without the permission) the
  guess is assumed for that gateway only, so a request presigning many parts asks once, but
  nothing is stored. A spent
  upload refused for its region is reported, and the region it named is learned for the next
  attempt.
- **A HEAD's bodiless 400 is never read as a region refusal**, even with `x-amz-bucket-region`:
  AWS and MinIO send that header on every answer, so it would turn unrelated failures into a
  wrong 422.
- A hint is never trusted: a call signed by a stale one is refused and corrected like any other.

### Storage endpoints

A connection's `serviceEndpoint` is a URL the user chose, and object reads return the response body
to that user. **Every client that connects to a user's endpoint, `S3Client` or not, must be built from
`GuardedHttp.clientBuilder()` (`service/storage/`)**, which resolves through the policy and uses no proxy, so a host with any non-public address (`PublicAddresses`) is refused at
connect time. A client built another way, or one that honours a proxy, reopens the file browser as a
proxy into this deployment's own network.

### Conditional writes by provider

What a provider honours on a PUT is `ProviderCapabilities`, decided in `S3ClientProvider` (read
through `capabilitiesOf`, and carried by the gateway it builds as `StorageGateway#capabilities`; a
scope passes it through unchanged) and nowhere else. **Each condition is off unless the provider is
known to honour it**: a header a provider ignores reads as protection that is not there, and the
caller is told the write succeeded. A provider is added only when something in the connection
identifies it (today the only test is `isAwsConnection`) and its behaviour is shown, not assumed.

- `honoursIfNoneMatch`: a presigned PUT is signed create-only (log ingest, MCP `create_upload_link`).
- `honoursIfMatch`: the web save (`POST /api/s3/object/content` with `If-Match`) and MCP
  `write_object` with `ifMatch` leave the check to the PUT. **Elsewhere `S3Service` (asking the
  gateway's `capabilities()`) HEADs the object
  first and refuses a different ETag (or a missing object, as AWS's 404) before writing**, and still
  sends `If-Match`, so a provider that honours it unannounced closes the gap too. The answer's
  `ifMatchCheck` says which happened: `CHECKED_BY_PROVIDER`, or `CHECKED_BEFORE_WRITE`, where a
  change landing between the HEAD and the end of the write is overwritten (for a save sent in parts,
  that is the whole upload). Null for a write without `If-Match`. A HEAD's 404 has no body, so a
  listing tells a missing bucket (its own `NoSuchBucket`) from a deleted object. The compare takes
  an `If-Match` list and any case of hex, and compares strongly (RFC 9110): a weak tag on either side
  matches nothing.
  A conflict the compare finds is the same 412 `WriteConflict`, with no `provider` block (no
  provider refused anything).

| Provider | Identified by | `If-None-Match: *` on PUT | `If-Match` on PUT | Treated as |
|---|---|---|---|---|
| AWS S3 | `isAwsConnection` | honoured | honoured (412; 404 for a missing key; 409 `ConditionalRequestConflict` for a race) | both honoured |
| MiniStack (the IT backend) | nothing | honoured | honoured on a single PUT, not on `CompleteMultipartUpload` | neither |
| MinIO | nothing in the row | honoured | honoured | neither |
| SeaweedFS | nothing | ignored silently | not checked here | neither |
| IDrive e2, Wasabi, R2, Backblaze B2, Ceph and others | nothing in the row | not checked here | not checked here | neither |

Why no live probe: the only proof is a PUT with a wrong ETag that should answer 412, and it has to
write to the user's bucket. On a provider that ignores the header that PUT creates the object; a
scoped connection may hold no key it can write outside the user's files, a share recipient may hold
less than WRITE, a versioned or object-locked bucket keeps what it wrote, and an automation watching
the folder would send it on. The compare before the write costs one HEAD on a conditional save,
needs only the read the caller already did, and is right on every provider.

### Requests to a URL a user or client chose (`security/outbound/`)

A request whose URL is not a storage endpoint (a client metadata document, a webhook delivery) goes
through **`GuardedHttps`**, never `java.net.http.HttpClient`: it resolves the host once, refuses it
if **any** address is not public (`PublicAddresses`), connects the socket to a checked address and
runs TLS over it with SNI and HTTPS endpoint identification, without a proxy, inside one total
timeout and an in-flight cap (*Why a socket* in `mcp-oauth.md`). `GuardedHttpsGet` accepts only a
200 and caps the body. `GuardedHttpsPost` takes any status as an answer, never follows a 3xx, keeps
2 KB of the body, and refuses caller headers that steer the request (`Host`, framing, `Connection`,
`Proxy-*`) or could smuggle one. The GET takes a host name on port 443 only; the POST takes what
`WebhookTargetPolicy` lets an automation save, any port and an address as the host (TLS then
verifies the certificate against that address, with no SNI), each address still checked.
`app.webhooks.allow-private-targets` lifts the address check for the POST alone, and
`app.storage.allow-private-endpoints` lifts neither.

### Object metadata

`POST /object/multipart` validates `userMetadata` — header-token keys, no
case-collisions, no control characters, 2 KB ceiling measured on the **encoded** value.
`POST /object/metadata` deliberately validates nothing, because it replaces values an object already
carries and validating them made such objects uneditable. Don't "fix" the asymmetry.

A value a Latin-1 header cannot carry travels as an RFC 2047 encoded-word. `UserMetadataCodec` runs
only in `V2StorageGateway` — at its `.metadata(...)` write sites (`encodeForSigning` where the PUT
is presigned) and the `getObjectMetadata` read site — and those are the only places a value changes
shape; encoding anywhere above them double-encodes. The system headers (`contentType` and friends)
are structured values and must never go through it. A `contentDisposition` carrying a filename
Latin-1 cannot represent is instead re-emitted by `ContentDispositionEncoder` as the RFC 6266 dual
form, at the same write sites and nowhere else. That one is write-only — never decode it on read,
or the editor's round trip stops being byte-stable. A control character and the four
token-valued system headers are out of its reach and still corrupt silently.

The **storage class travels outside `rawMetadata` and outside the `headers` map**, as its own
`ObjectMeta` component and its own `replaceObjectMetadata` parameter, and is only ever set from what
a HEAD reported. Never route it through either map and never give `applySystemHeaders` a
`storage-class` case.

### The viewer's tab link

Every presigned GET is an attachment except one: `GET /object?internal=true&inline=true`
(`S3Service#getInternalTabLink`), the viewer's Open in new tab. It is inline **only for an
extension in `TAB_SAFE_TYPES`**: the image, video and audio formats browsers render, PDF, and plain
text (as `text/plain; charset=utf-8`, or a browser garbles UTF-8). The type is then forced from that
list, whatever the object was stored with, so an object named `photo.jpg` that holds HTML is answered
as an image and never runs. HTML, SVG, XML, scripts, unknown names and formats a tab cannot render
stay attachments: shown inline, the first would run on the bucket's origin, the last would open as a
broken player. The list is explicit rather than read from a MIME table, because Spring's
`mime.types` and the web app's npm `mime` disagree, and a whole `video/*` reaches `index.ts`. Widening it
is a security decision, not a convenience; the web app's copy for device connections is `tabSafeType` in
`common/file-types.ts` and must move with it. `S3ObjectLifecycleE2ETest` fetches the link to check
the storage answers the forced headers, and the real-backend presign test checks each provider does. `inline` without `internal`, or
with `upload`, is a 400.

### Upload and relay links

`POST /object/upload-link` is the internal single PUT with attributes (content type, language,
cache-control, user metadata) signed in; it answers the headers the PUT must send and the caller's
`permission` at the key, which a multipart completion would otherwise have answered. The web app copies a
small object through it in one request where multipart took three. A header value that is not
printable ASCII, or user metadata over S3's ceiling in its signed form (Latin-1 is base64-wrapped
there), is a 400, and the web app falls back to multipart. `POST /object/relay-links` is the same PUT for a
copy between two connections, answered with the source's metadata and internal GET link in one
call. Its attributes are read from the source, never its Content-Disposition, which names the
source key, and `upload` is null rather than a 400 where a signature cannot carry them or the
source has a Content-Encoding (a browser reads it decoded).

`POST /object/upload-links` signs the plain internal upload link (`internal=true&upload=true`) for
1 to 100 keys of one bucket in one request (`S3Service.MAX_KEYS_PER_UPLOAD_LINKS_REQUEST`), in the
order sent, with `expiresInMinutes` from `effectivePresignMinutes`, so a share recipient is told the
share's cap. Every key goes through the same gateway, so each is checked as the single link checks
it. A blank key is a 400 before anything is signed; one refused key refuses the whole request.
Per-key results would buy nothing: the web app never asks for a key its UI did not allow, and when a
batch is refused it signs each file of it alone, which isolates the refused one with the single
route's own answer.

`POST /object/relay-links/batch` is `relay-links` for up to 100 objects between the same two
buckets, so a folder of 500 small objects costs 5 backend calls rather than 500. Each object costs a
source metadata read, so sources are read 8 at a time on virtual threads; answers keep request
order. One object the storage or the caller's access refuses refuses the whole request, as
`upload-links` does. `expiresInMinutes` is the shorter of the GET's and the PUT's
`effectivePresignMinutes`.

### Lifetimes of the web app's own links

The `internal=true` links are the web app's, not the user's: the share and download dialog asks for
its own `expirationMinutes` (default 180). A GET, tab link included, lives
`INTERNAL_GET_LINK_MINUTES` (3 h); the single-PUT upload link lives `INTERNAL_PUT_LINK_MINUTES`
(1 h), as do the PUTs of `POST /object/upload-link`, `POST /object/upload-links` and `POST
/object/relay-links`.
S3 checks a presigned signature when a request starts, so a stream or upload already under
way runs past either; only a request started later (a seek, a range read, a resumed download)
needs a fresh link, and the web app asks for one there rather than holding a link for long. Earlier
both lasted 7 days, and a viewing link sits in the DOM and in a player's "Copy video address".
Lengthening either again is a security decision, as widening `TAB_SAFE_TYPES` is. A shared
connection still caps both at 60 minutes (`ScopedStorageGateway.MAX_PRESIGN_MINUTES`).

## Secret management

`app.password` (`APP_PASSWORD`) is the master key. While it is blank the server does not start, so no
credentials are stored under an empty key. `EncryptionKeyCheck` refuses before any bean exists, so
before Flyway changes the database; `EncryptorService`'s constructor refuses too, as the backstop.

The check is an `ApplicationContextInitializer`, which runs after every `EnvironmentPostProcessor`, so
after anything that supplies the key. A deployment can fetch the key from its own secret
manager by adding a jar with an `EnvironmentPostProcessor` that sets `app.password`.

`ClasspathHygieneTest` keeps gRPC and the Google client libraries out: they cost about 35 MB at boot.

## A metadata edit must not move the object to a cheaper tier

Editing metadata is a self-copy with `MetadataDirective.REPLACE`. That directive drops every system
header the request does not carry, which is why `mergeUserMetadata` reads the object first and hands
`Content-Type` and its neighbours back across. The storage class is the same problem with a worse
failure: `CopyObject` given no storage class writes `STANDARD`, so an object stored as `STANDARD_IA`
or `GLACIER_IR` was silently moved back every time anyone edited its metadata — a change to what the
user pays, reported as success.

It has always behaved that way behind `POST /object/metadata`. `set_object_metadata` is what made it
worth fixing: an agent edits metadata far more often than a person clicking the editor, and the
tool's own description promises the content is untouched.

**Why it is not another entry in `rawMetadata`.** That map is the obvious place — it already carries
`Content-Type` and already round-trips through the write. It is also the wrong place twice over.
`ObjectMetadataDto` hands the map to the web app as an editable key/value list, so the class would
become a free-text row in the metadata editor. Worse, `S3Service#setObjectMetadata` collects that
list straight back into the `headers` map and is deliberately unvalidated — so a
`storage-class` case in `applySystemHeaders` would let anyone who can edit metadata trigger a
storage transition by adding a row, whether or not the UI ever showed one. A tier change is billable
and, for the archive classes, not freely reversible. It gets a parameter the server alone fills.

**Where the test has to live.** MiniStack keeps the storage class across a self-copy that omits it,
so an integration test asserting the class after an edit passes with the fix removed. The behaviour
that matters is AWS's, and the only honest place to pin it is the request that leaves —
`V2StorageGatewayMetadataTest` captures the `CopyObjectRequest`. The integration test keeps the half
a real backend does show: that the class is reported by a HEAD at all, which is what
`ObjectMeta#storageClass` depends on.

Still reset by the self-copy, in two groups. `Expires`, `websiteRedirectLocation` and the three
object-lock fields are already on the `HeadObjectResponse` the edit reads, so carrying them costs
nothing but an entry in `rawMetadata` and in `applySystemHeaders` — `Expires` belongs with
`Content-Type` and is caller-editable; the object-lock fields do not, and re-sending a retention date
can extend or be refused. Object tags and ACLs need calls the code does not make at all
(`GetObjectTagging`, `GetObjectAcl`); tags in fact survive, because `CopyObject` defaults
`taggingDirective` to `COPY`. The SSE key is the one to leave alone: re-sending `ssekmsKeyId` fails
the copy for a caller without `kms:Encrypt`.

That `rawMetadata` and `applySystemHeaders` are two hand-kept lists which must agree is how the first
group went unnoticed. A single table of header name, HEAD getter and copy setter would make the
omission impossible rather than merely unlikely.

## Storage endpoints are judged where the client connects

Before this check the endpoint was used as typed, so `http://localhost:8081` with bucket `actuator` and key
`metrics` read the management port, and `http://169.254.169.254` read the cloud metadata service from
the worker's host.

The rule lives in the resolver because the addresses Apache's `DnsResolver` returns are the ones it
connects to. A check made before the request, then a second resolution by the client, is open to
DNS rebinding: the first answer public, the second internal. Proxies are switched off on the same
client for the same reason, since through a proxy the target is resolved by the proxy and the
resolver only ever sees the proxy's own host.

Two checks sit in front of it, and neither is the enforcement:

- **Saving** a connection refuses a non-http(s) or non-public endpoint with a 400, so the user hears
  why instead of seeing every later call fail. A host that does not resolve yet is allowed, because
  the resolver judges it again on every connect. Testing a connection goes straight to the client,
  where a refused host reads as `UnknownHost` ("Service point is incorrect" in the app).
- **The bucket-exposure probe** asks the policy before sending, so a refused endpoint reads
  `unaddressable` rather than a network failure.

The probe itself is sent through `GuardedHttp.clientBuilder()` (`service/storage/`), the same guarded,
proxy-less Apache client as the SDK's, and not `java.net.http.HttpClient`. That client resolves on
its own and cannot be given a resolver or pinned to an address, and the object probe runs only after
an authenticated listing of the user's own endpoint. A server that stalls that listing past the
JVM's 30-second DNS cache could get a fresh, internal answer for the object probe. **Any new client
that connects to a user's endpoint must come from `GuardedHttp.clientBuilder()`.**

AWS endpoints are not judged: `resolveTarget` routes any `*.amazonaws.com` host to the SDK's own AWS
endpoints, so the user's string is never dialled.

`app.storage.allow-private-endpoints` turns the address rule off for the whole deployment. It is for
dev against MiniStack and for self-hosting with storage on a private network. It is all or nothing:
turning it on also lets every user reach loopback, the management port and the metadata service, so a
deployment that sets it must not expose anything there it would not hand to its users.

A provider's dedicated install names its own S3 and STS hosts instead, in `provider.storage-hosts`
(`docs/configuration.md`, *Dedicated install*). Only the install's own clients for the provider's
storage resolve through `StorageEndpointPolicy#providerStorageDnsResolver`. It allows exactly
those host names on any address and judges every other host, a sub-domain of a named one included,
as before. Such a client is built from `GuardedHttp` with this resolver and never takes a host from
user input. `dnsResolver()` and `refusal()`, which every user's connection goes through, make no
exception for them, so a user can never reach a private address. The metadata address, the
storage's admin API and the provider's login service stay out of reach, where the global switch
would hand them to every user. A named host is reachable on every port; the code that builds the
client chooses the port.

## Copying past 5 GiB

`POST /api/s3/object/copy` (and MCP's `copy_object`/`move_object`, which share
`S3Service#copyObject`) copies with one `CopyObject`, which S3 refuses above 5 GiB. Above that, the
same request now runs `ServerSideMultipartCopy`: `CreateMultipartUpload`, then `UploadPartCopy` for
every range, eight parts in flight, then `CompleteMultipartUpload`. No bytes pass through the
backend either way. Load-bearing:

- **Every part is pinned to the source ETag read by the HEAD** that chose the path, the same pin the
  transfer engine uses. Unpinned, a source overwritten mid-copy assembles into one object from two
  revisions with no error.
- **The new object carries the source's headers, user metadata and storage class.** A multipart
  upload starts bare, unlike `CopyObject`'s default `MetadataDirective.COPY`. The storage class is safe
  to carry because one gateway means one provider. Tags are not carried, as in the transfer
  engine.
- **A failure aborts the upload only after every in-flight part has returned.** Parts are not
  interrupted: a part that lands after its abort leaves billed storage nothing names. Workers stop
  drawing new part numbers once one part has failed.
- **A move deletes the source only after `CompleteMultipartUpload` returns**, through the same
  `deleteAfterCopy` sequencing as the single copy.

**Why synchronous rather than a transfer job.** The transfer engine already does this, with
progress, cancel and resume. But a deployment may run no worker, and
there a job would wait in the queue forever. The request is bounded by whatever limit the ingress sets
(100 seconds behind Cloudflare, for example),
and the per-call `API_LONG_RUNNING_CALL` timeouts still govern each part. Parts are 256 MiB, larger
only when an object needs more than 10,000 of them, so a 5–6 GiB object runs about 24 parts, three
rounds of eight. Throughput is provider-dependent, so the ceiling on what finishes inside 100 s is
not fixed. Above it, the browser sees a gateway timeout while the request thread keeps going: the
copy completes, and on a move the source is still deleted afterward. The browser therefore reports
a failure for an operation that succeeded. This is the case for moving very large copies to a
transfer job once the worker ships.

## Encryption

`EncryptorService` writes AES-GCM `v2:` envelopes with the master password from `app.password`, and
still reads the legacy `Encryptors.delux()` hex a row carries until its next write. Each S3
connection has its own random salt stored alongside the encrypted secret key.

## A secret that will not decrypt is a user-fixable state, not a server fault

Both decrypt branches throw `SecretDecryptionException`. Before that the legacy branch wrapped
nothing, so Spring's own `IllegalStateException("Unable to invoke Cipher due to bad padding")`
reached the browser as a 500 with a long stack trace naming no connection.

The two branches **must classify failure identically**: they each catch `RuntimeException`, because
the KDF raises its own `IllegalStateException` on a corrupt salt, and a narrower catch on one side
meant the same damaged row answered 409 as legacy hex and 500 as a `v2:` envelope. A row's storage
format is not something a caller may feel.

`ConnectionSecrets` (in `service`, beside its two consumers — *not* in `security`, which is otherwise
entity-free) is **the only place that decrypts a saved connection's secret**; every call site goes
through it (`S3ConnectionService` twice, `S3ClientProvider` once) because it is the one layer holding
both the ciphertext and the row's identity — `EncryptorService` is handed a value and a salt and
cannot know which row failed. Nothing enforces that invariant at compile time (`decrypt` stays public
for `S3ConnectionLifecycleE2ETest`), so a new direct call site would silently regress to a 409 naming
no connection.

It logs one WARN carrying `userId`, `connectionId`, and — for the expected failure, a failed tag
check — **the root cause as text, never the throwable**. It must be the *root*: `delux` nests the tag
check inside its own `IllegalStateException`, so the immediate cause reads `AEADBadTagException` on a
`v2:` row and only `IllegalStateException: …bad padding` on a legacy one, so
reading the immediate cause would hide the diagnosis for every legacy row.

Any **other** cause keeps its stack trace: it is rare enough that it cannot flood, and since the
advice and `McpStorageErrors` are both deliberately silent, that line is the only record of it.
Suppressing noise must not suppress the diagnosis.

`RefusalAdvice` maps it to **409** plus `fieldErrors[].errorCode = SecretKeyUnreadable`,
reusing the vocabulary `S3ConnectionController` already returns for `InvalidAccessKeyId`;
`spring.mvc.problemdetails` is deliberately left unset, since enabling it would reshape every error
response in the app.

Note the app also answers **422** with `field: secretKey` for `SignatureDoesNotMatch` on the
connection-test path — same shape, different status, distinguished by `errorCode`.
`McpStorageErrors` carries its own branch telling the model retrying cannot help — without it the
generic catch-all invites a model to retry a call that can only succeed after a human re-enters the
key.

## User metadata on writes

`POST /object/multipart` validates `userMetadata`; `POST /object/metadata` validates nothing. The
asymmetry is deliberate.

What the create call accepts, all refused with a 400 raised *before* the upload is opened (an upload
created and then abandoned bills for its parts until something aborts it, and nothing would):

- a key must be an RFC 7230 token — anything else splits or corrupts the `x-amz-meta-<key>` header;
- two keys differing only in case are refused, because S3 lower-cases metadata names, so both arrive
  as one header and one value is silently lost;
- a value must carry no control character (`isStorable`) — refused rather than encoded, because a
  value carrying one is a mistake rather than a filename;
- the total is capped at S3's own 2 KB (`MAX_USER_METADATA_BYTES`), counted in UTF-8 bytes of the
  **encoded** value and accumulated across the map — checked inside the loop, because a JSON body
  escapes Tomcat's `maxPostSize` and a large map would otherwise be fully re-encoded before anything
  was refused.

The second endpoint *replaces* metadata an object already carries, so refusing a value written before
these rules existed made that object permanently uneditable: the value comes back on read, goes out
again on save, and no request removes it without sending it once more. Validating a field that is new
has no such history behind it. Pinned by
`S3ServiceUserMetadataTest#setObjectMetadata_acceptsAValueTheCreateCallRefuses`, because adding the
call back otherwise breaks no test.

## Why values are encoded

Every entry becomes an `x-amz-meta-<key>` request header, and header values go on the wire as
Latin-1. `UserMetadataEncodingIT` shows what that costs: written verbatim, a CJK value reaches the
backend as `??` and the call answers 200. Nothing below the application layer fixes it — the value
has to leave the gateway already representable.

`UserMetadataCodec` encodes what a header cannot carry as an RFC 2047 encoded-word
(`=?UTF-8?B?<base64>?=`) only in `V2StorageGateway`, and those are the only places a value changes
shape: the `.metadata(...)` write sites (`createMultipartUpload`, `putMultipart`,
`replaceObjectMetadata`, and `withAttributes`, which signs with `encodeForSigning` for a presigned
PUT) and the read site (`getObjectMetadata`). Everything above them — REST, MCP,
`UserMetadataRules` — handles values as the user typed them; `UserMetadataRules` only asks
`encodedSize` (or `signedSize`, for a presigned PUT) what a value costs against the ceiling.

The form is self-describing, which is the whole reason for choosing it: a decoder can tell an encoded
value from a literal one, so a value stored before this existed, or written by another tool, comes
back untouched. Percent-encoding carries no such marker and would silently rewrite a legitimate value
containing `%20`. Three consequences worth keeping:

- a value already inside the range a header carries (printable ASCII, `[0xa0,0xff]`) is written
  verbatim, so nothing already stored is rewritten;
- a literal that happens to look like an encoded-word is itself encoded on the way out, or reading it
  back would hand the user something they never typed;
- decoding is strict — non-base64, or base64 over bytes that are not UTF-8, is left alone rather than
  turned into replacement characters.

The one case the marker cannot settle: a value another tool stored as a *literal* `=?UTF-8?B?...?=`
reads back decoded, and saving it then writes the decoded form. Nothing distinguishes it from a value
this app encoded, and no in-band marker ever could; the out-of-band alternative — a second metadata
entry recording which values are encoded — spends the same 2 KB budget the encoding exists to fit
inside.

The system headers do not go through any of this. `contentType` and friends are structured values,
and RFC 2047-encoding one would corrupt it.

What it costs, permanently: a value that had to be encoded is *stored* encoded, so a CJK filename
reads as `=?UTF-8?B?...?=` in the provider's own console, in `aws s3api head-object`, and to any other
tool touching the bucket. That is the price of storing it at all — the same value was previously
stored as `??`, which nothing anywhere recovers. Everything this app shows a user comes through the
decoding read site; everything outside it sees the encoded-word.

Decoding on read is also what keeps `POST /object/metadata` safe to leave unvalidated: the editor
receives a decoded value, sends the same one back, and it re-encodes on the way out — the round trip
that forced that endpoint to be unvalidated in the first place.

The 2 KB ceiling is measured on the encoded form. Base64 costs a third more plus the wrapper, and
S3's limit applies to what is on the wire, so counting the raw value would pass a request S3 then
refuses.

Caveat worth knowing: the corruption this works around is measured against MiniStack only. The
mechanism looks client-side (the SDK encodes and signs consistently), but it has not been verified
against AWS or IDrive e2, and `gradle realBackendTest` runs by hand only.

Metadata can only be set when a multipart upload is opened — not on a part, not on completion — so
the create call is the only place a copy can preserve what the source object carried. A presigned
single PUT cannot carry it either unless the headers are signed in.

### Why contentDisposition is encoded differently

`Content-Disposition` has grammar, so the encoded-word above is not available to it — but it has its
own mechanism, RFC 6266's `filename*=UTF-8''...`, and `ContentDispositionEncoder` uses it at the two
write sites where a disposition reaches an SDK request. The third place one reaches the SDK,
`presignGet`'s `responseContentDisposition`, needs nothing: `S3Service#contentDisposition` builds
that one (attachment, or inline for the tab link) from the object key through Spring's own builder,
so it is already in the dual form.

It is deliberately not the mirror of the metadata codec. Three differences:

- It rescues only what Latin-1 cannot represent. A control or C1 character is representable, so
  re-emitting would carry it into the `filename` fallback unchanged and rescue nothing; such a value
  is left as sent, and refusing it belongs with the other create-path validation.
- It fires only on a value that would otherwise be destroyed. Spring's `ContentDisposition.parse`
  models `type`, `name`, `filename` and `filename*` and silently drops everything else, so
  canonicalising every value would cost legitimate objects their `size` or `creation-date` for no
  gain. A value a header already carries — the overwhelming majority — is written untouched, as is
  one Spring cannot parse or rebuild.
- There is no decode on read. The RFC 2047 encoded-word is a private wire form no user should see,
  which is why the metadata read site decodes it. The dual form is the opposite: it is the value's
  legitimate representation, understood by browsers, provider consoles, and this app's own download
  path. Decoding it would be lossy in exactly the way above, and it would break the web app's relay
  copy, which reads a source object's disposition and writes it back — the stored dual form is
  ASCII, so it crosses that path untouched and lands byte-identical.

The round-trip property that keeps `POST /object/metadata` safe to leave unvalidated still holds, by
a different route: the editor reads the stored dual form, sends the same string back, and it is
already something a header carries, so it is stored unchanged.

What it costs: a rescued value is *stored* in the dual form, so the editor shows
`filename="__.mp4"; filename*=UTF-8''%E6%97%A5%E6%9C%AC.mp4` rather than the filename as typed. That
is the stored truth — the same trade the metadata encoding makes.
