# @stream-vessel/s3-endpoint-kit

Parse, validate and normalise S3-compatible endpoints. **Zero dependencies, no framework.**

If your app has an "S3 endpoint" text field, it has to answer this: the user pasted
`https://mybucket.s3.us-east-1.amazonaws.com/photos/a.jpg` — what did they mean? This library answers
it for AWS, Cloudflare R2, Backblaze B2, Wasabi and DigitalOcean Spaces, and knows when to keep its
mouth shut for MinIO and self-hosted gateways.

```ts
import { detectBucketInEndpoint, inferProviderFromEndpoint } from '@stream-vessel/s3-endpoint-kit';

detectBucketInEndpoint('https://mybucket.s3.us-east-1.amazonaws.com/photos/a.jpg', 'aws');
// {
//   correctedEndpoint: 'https://s3.us-east-1.amazonaws.com',
//   extractedBucket:   'mybucket',
//   style:             'virtual',
// }

inferProviderFromEndpoint('mybucket.s3.us-east-1.amazonaws.com');
// 'aws'
```

Note the difference in input: `detectBucketInEndpoint` accepts a full URL and drops any path,
but `inferProviderFromEndpoint` expects a **host\[:port\]** and does not strip one — hand it a URL
with a path and the path becomes part of the host, so nothing matches and you get `'other'`.

The same call handles path-style, because which style applies is decided by the shape of the *host*,
not by whether a path is present:

```ts
detectBucketInEndpoint('https://s3.us-east-1.amazonaws.com/mybucket', 'aws');
// { correctedEndpoint: 'https://s3.us-east-1.amazonaws.com', extractedBucket: 'mybucket', style: 'path' }
```

## Install

Not yet published to npm — see [Status](#status).

## Provider support

| Provider | `ProviderId` | Host suffix | Canonical (bucket-less) shapes |
|---|---|---|---|
| AWS | `aws` | `amazonaws.com` | `s3\|s3-fips\|s3-accelerate[.<region>]`, `s3.dualstack.<region>` |
| Cloudflare R2 | `r2` | `r2.cloudflarestorage.com` | `<32-hex-account>` |
| Backblaze B2 | `b2` | `backblazeb2.com` | `s3.<region>` |
| Wasabi | `wasabi` | `wasabisys.com` | `s3[.<region>]` |
| DigitalOcean Spaces | `do_spaces` | `digitaloceanspaces.com` | `<known region>` |
| MinIO | `minio` | — | — |
| Ceph (RGW) | `ceph` | — | — |
| Other / self-hosted | `other` | — | — |

`minio`, `ceph` and `other` have no recognisable host by definition, so detection is disabled for them
rather than guessed at. DigitalOcean's regions are a fixed roster in `PROVIDER_HOST_PATTERNS`, not
a wildcard — an unlisted region falls through to `null` rather than being rewritten on a guess.

Two details that are deliberate, not oversights:

- **AWS `s3-website` hosts are excluded.** Those serve static website content, not the S3 REST API,
  so "correcting" a website URL into an endpoint yields a connection that can never succeed.
- **Matching is on a label boundary, never a substring.** `wasabisys.com.attacker.com` does not
  match Wasabi, and `amazonaws.com.cn` is not AWS.

## API

One entry point. No deep imports, so the internal file layout can change without a breaking release.

### Bucket-in-endpoint detection

```ts
detectBucketInEndpoint(endpoint: string, providerId: ProviderId): EndpointBucketDetection | null
conflictsWithTypedBucket(existingBucketPath: string | null | undefined, d: EndpointBucketDetection): boolean
inspectTestResponseForBucketScope(envelope: TestResponseEnvelope, endpoint: string, providerId: ProviderId): EndpointBucketDetection | null

interface EndpointBucketDetection {
    correctedEndpoint: string;   // endpoint with the bucket removed, scheme preserved as typed
    extractedBucket: string;
    style: 'virtual' | 'path';
}
```

`inspectTestResponseForBucketScope` is for the case detection alone can't see: a bucket-scoped
endpoint answers `ListBuckets` with `200` and an *empty list*, so the response looks like a healthy
service endpoint that simply owns no buckets. Pass it the response headers (lowercased) plus any
parsed XML error `Code`/`Resource`, and it fires on `x-amz-bucket-region` or on a bucket-scoped error
code, then defers to `detectBucketInEndpoint`.

```ts
interface TestResponseEnvelope {
    headers: Record<string, string>;   // keys lowercased
    errorCode?: string;                // `Code` from a parsed XML error body
    errorResource?: string;            // `Resource` from a parsed XML error body
}
```

### Providers

```ts
inferProviderFromEndpoint(endpoint: string | undefined | null): ProviderId   // 'aws' when empty, 'other' when unknown
providerLacksVersioning(endpoint: string | undefined | null): boolean        // true only for a known provider without it (R2)
getProviderTemplate(id: ProviderId): ProviderTemplate
PROVIDER_TEMPLATES: readonly ProviderTemplate[]                              // canonical tile order
PROVIDER_HOST_PATTERNS: Readonly<Record<KnownProviderId, ProviderHostPattern>>

interface ProviderTemplate {
    id: ProviderId;
    label: string;              // 'Cloudflare R2'
    endpointExample?: string;   // host shape for the placeholder; never prefilled
    requiresEndpoint: boolean;
    defaultPathStyle: boolean;  // true for MinIO and Other…
    defaultRegion?: string;
    supportsAssumeRole: boolean;
    roleArnRequired: boolean;   // AWS and Ceph; MinIO's AssumeRole takes none
    bucketVersioning: boolean;  // false for R2, whose docs list GetBucketVersioning as not implemented
}
```

`ProviderTemplate` (form defaults) and `ProviderHostPattern` (host grammar) are kept as two records
keyed by their own id rather than merged into one. Merging would make `hostSuffix` optional, which
silently loses exhaustiveness — a new provider would compile clean with no host grammar and just
stop being detected.

### URL parsing and building

```ts
buildServiceUrl(endpoint: string, bucket?: string, pathStyle?: boolean): string
extractUrlParts(raw: string): ExtractedParts
guessHostKind(host: string): 'ipv4' | 'ipv6' | 'fqdn'
isAwsEndpoint(endpoint: string): boolean
hostSuffixMatches(host: string, suffix: string): boolean
defaultStsEndpoint(serviceEndpoint: string): string   // AWS's STS for AWS, else the service endpoint (MinIO, Ceph)
isValidIPv4 / isValidIPv6 / isValidFqdnOrSingleLabelName / isValidPort / isAllowedProtocol
ipv6PortWithoutBrackets
```

`extractUrlParts` and everything built on it expect a **host\[:port\]**, not a URL with a path.

`buildServiceUrl` returns `''` — not a throw — for anything it cannot build, so it drops into a form
field cleanly. The one exception is an explicit non-HTTP protocol, which throws, because that is a
typo worth surfacing rather than swallowing.

```ts
buildServiceUrl('s3.wasabisys.com');                             // 'https://s3.wasabisys.com:443'
buildServiceUrl('https://s3.wasabisys.com', 'mybucket', false);  // 'https://mybucket.s3.wasabisys.com:443'
buildServiceUrl('http://127.0.0.1:9000', 'mybucket', true);      // 'http://127.0.0.1:9000/mybucket'
buildServiceUrl('http://127.0.0.1:9000', 'mybucket', false);     // '' — an IP host cannot serve virtual-host style
buildServiceUrl('http://[2001:db8::1]:9000');                    // 'http://[2001:db8::1]:9000'
buildServiceUrl('http://2001:db8::1:9000');                      // '' — IPv6 with a port needs brackets
```

### `s3://` URIs

```ts
parseBucketPath('s3://mybucket/photos/2024/');  // { bucket: 'mybucket', prefix: 'photos/2024/' }
parseBucketPath('/mybucket/photos');            // { bucket: 'mybucket', prefix: 'photos' }
normalizeBucketPath('mybucket/photos');         // 'mybucket/photos/'
```

### Region recovery

```ts
regionMismatchFromError(err: any): RegionMismatch | undefined   // { signedRegion?, expectedRegion }
parseRegionFromError(err: any): string | undefined              // its expectedRegion
bucketRegionHeader(err: any): string | undefined
statedRegion(location: string | undefined | null): string | undefined
startingRegion(serviceEndpoint, typedRegion?): string
plainRegion(region): string | undefined
```

`regionMismatchFromError` decides that a refusal was for the signing region, and which region it
asks for, the way the server's `WrongRegion` does: only statuses 301/400/401/403; the AWS phrase
(`the region 'us-east-1' is wrong; expecting 'eu-cz-1'`) read loosely, under any code, for MinIO,
Oracle and RunPod's variants; the `Region` element and `x-amz-bucket-region` only on a refusal that
is about the region. A refusal that asks for the region it was signed with is no mismatch.

`bucketRegionHeader` reads `x-amz-bucket-region` off any failed response, a HEAD's bodiless 400
included: worth caching, but no evidence of a wrong-region refusal. `statedRegion` reads a
`GetBucketLocation` answer (none and `US` are us-east-1, `EU` eu-west-1). `startingRegion` is the
region a connection is first signed for: the one typed, else off AWS the one its host names
(`endpointRegion`), else us-east-1. Every region passes `plainRegion` first.

## Adding a provider

Four edits, all in `src/providers.ts`. Two are enforced by the compiler, one by a test, one by
nothing — do them in this order and you cannot get it wrong.

**1. Add the id to `ProviderId`.**

```ts
export type ProviderId = 'aws' | 'r2' | 'b2' | 'minio' | 'wasabi' | 'do_spaces' | 'gcs' | 'other';
```

On its own this **fails the build with two errors**, which is the design working — the two records
are `Record<ProviderId, …>` and `Record<KnownProviderId, …>`, so neither can be under-filled:

```
error TS2741: Property 'gcs' is missing in type '{ aws: …; }' but required in type 'Record<ProviderId, ProviderTemplate>'.
error TS2741: Property 'gcs' is missing in type '{ aws: …; }' but required in type 'Readonly<Record<KnownProviderId, ProviderHostPattern>>'.
```

**2. Add form defaults to `PROVIDER_TEMPLATE_MAP`** (clears the first error).

```ts
gcs: { id: 'gcs', label: 'Google Cloud Storage', requiresEndpoint: true, defaultPathStyle: false, supportsAssumeRole: false, roleArnRequired: false },
```

Templates never prefill a host — not even for a provider with a single global endpoint. Every hosted
provider in this registry is region- or account-scoped, and a prefill is confidently wrong for most
buckets: Wasabi's `s3.wasabisys.com` was us-east-1 only, and `followRegionRedirects` cannot re-target
an explicit endpoint. Give `endpointExample` the host shape instead (`s3.<region>.example.com`); it
renders as the field's placeholder, and the registry spec checks it is a canonical host under the
provider's grammar. Set `defaultPathStyle: true` only if the provider cannot do virtual-host
addressing. `minio`, `ceph` and `other` default to it because a self-hosted server or an IP endpoint
almost never has the wildcard DNS that virtual-host addressing needs; a saved connection keeps the
`pathStyle` it was stored with.

**3. Add host grammar to `PROVIDER_HOST_PATTERNS`** (clears the second error).

```ts
gcs: {
    id: 'gcs',
    hostSuffix: 'storage.googleapis.com',
    canonicalLeading: [
        [S3],           // s3.storage.googleapis.com
    ],
},
```

`canonicalLeading` lists the label shapes that may appear **in front of** `hostSuffix` on a
*bucket-less* host. Anything not matching one of them is read as carrying a bucket in its leftmost
label. Each entry is an array of matchers, one per label, matched by position and length:

| Matcher | Matches |
|---|---|
| `S3`, `DUALSTACK` | that exact label |
| `ANY_LABEL` | any single label — use for a region or account id you don't want to enumerate |
| a `Set` | one of a fixed roster, e.g. `DO_REGIONS` |
| any `RegExp` | e.g. `/^[a-f0-9]{32}$/` for R2's account id |

Get this list from the provider's own docs, and **enumerate rather than wildcard when the roster is
short and stable** — `ANY_LABEL` in the leading position means a bucket-carrying host can be
mistaken for a canonical one, which suppresses detection. Exclude any host that does not serve the
S3 REST API: AWS's `s3-website` hosts are left out for exactly this reason, since "correcting" a
website URL yields a connection that can never test successfully.

**4. Add it to `PROVIDER_TEMPLATES`,** in the position you want it to appear in a provider picker.

```ts
export const PROVIDER_TEMPLATES: readonly ProviderTemplate[] = [
    …,
    PROVIDER_TEMPLATE_MAP.gcs,
    PROVIDER_TEMPLATE_MAP.other,   // keep 'other' last
];
```

**This step is not type-checked** — the array is hand-ordered and the compiler is happy without it.
The `registry consistency` block in `providers.spec.ts` is what catches it:

```
registry consistency has a form template for every provider with a host grammar FAILED
  Expected [ 'aws', 'r2', 'b2', 'minio', 'wasabi', 'do_spaces', 'other' ] to contain 'gcs'.
```

### If the provider has no recognisable host

Self-hosted or unknown-host providers (MinIO, Ceph, `other`) have no host grammar. For those, skip step 3
and instead exclude the id from `KnownProviderId`:

```ts
export type KnownProviderId = Exclude<ProviderId, 'minio' | 'ceph' | 'other' | 'my_provider'>;
```

Then add it to `NO_HOST_GRAMMAR` in `providers.spec.ts`. Note that step 4 is **not** covered by any
test for a host-less provider — the drift guard compares the two rosters, and a provider absent from
both looks consistent. Check the array by eye.

### Finally

Add a row to the provider table above, and a `detectBucketInEndpoint` case per host shape to
`endpoint-bucket.spec.ts` — at minimum one virtual-hosted host that should split, and one canonical
host that must return `null`.

If the provider documents a key format, add it to `KEY_SHAPES` in `src/credentials.ts`, and to
`DISTINCTIVE_ACCESS_KEYS` if the access key alone identifies it. If its error wording points at
one field, add a rule to `ERROR_RULES` there. `checkCredentials` only ever warns, so a shape taken
from examples rather than a spec cannot lock anyone out.

Both return facts, never sentences: `checkCredentials` a `kind` (plus `suggestedProvider` or the
API token's `token` owner) and `explainProviderError` an error code. The app owns all wording, so a
new kind or code also needs its text there.

## Design notes

**Bucket-name checking is precision-first here, and that is a choice.** `detectBucketInEndpoint`
rewrites an endpoint the user typed, usually behind a one-click button, so a false positive is
expensive and a miss is cheap — the user just fixes the field by hand. A validator gating a *save*
button wants the opposite bias, because a false rejection blocks the user entirely. If you have both,
keep them as two predicates; do not merge them. The concrete divergence is `xn--`, which AWS bans but
MinIO/R2/self-hosted may allow.

**Everything is a pure function.** No classes, no state, no I/O. `inspectTestResponseForBucketScope`
takes an already-made response as data rather than making a request, so the library never decides
how you talk to the network.

## Status

**Pre-release, not yet on npm.** Currently developed inside the
[Stream Vessel](https://streamvessel.com) frontend repo, where it is exercised by 110 unit tests plus
end-to-end coverage against a bucket virtual-host stub. The API is settling; expect it to move before
a first published version.

Before publishing:

- A `LICENSE` file (the manifest declares AGPL-3.0-only; the file does not exist yet).
- `strict: true`.
- A build to `dist/`, and drop `"private": true` from the manifest in that same commit.
- Switch to `"module": "NodeNext"` / `"moduleResolution": "nodenext"` and add `.js` to the relative
  specifiers. With the current `ES2022`/`node` pair, TypeScript emits extensionless imports, which
  Node's ESM loader rejects — bundlers paper over it, so it stays invisible until publish day.
