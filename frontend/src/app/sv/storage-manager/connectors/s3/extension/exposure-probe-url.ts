import { awsRegionalHost, buildServiceUrl, isAwsEndpoint, plainRegion } from '@stream-vessel/s3-endpoint-kit';
import { encodePathSegments } from '../../../common/encode-path-segments';

/**
 * Where the anonymous exposure probe asks, and how a key is spelled once it gets there.
 *
 * Pure on purpose — no SDK, no zone, no injector — because every defect this feature can
 * have that *overstates* exposure lives here rather than in the verdict table.
 */

/**
 * A connection the SDK dials at AWS itself: it carries no endpoint of its own, or one naming
 * an `amazonaws.com` host. A blank endpoint is AWS by construction — that is exactly what the
 * S3 client does with it — and it is never fed to `buildServiceUrl`, which answers `''` for it.
 */
export function isAwsConnection(serviceEndpoint: string | undefined): boolean {
    const endpoint = (serviceEndpoint ?? '').trim();
    return !endpoint || isAwsEndpoint(endpoint);
}

/**
 * A bucket name this module is willing to interpolate into a host.
 *
 * A `/`, `?`, `#`, `@` or space in a label — impossible on AWS, not impossible in an
 * arbitrary S3-compatible listing — steers an unsigned GET at a different host entirely:
 * `evil/x` asks `evil` and treats the rest as a path, `a?b` asks `a`, `a@b` asks `b`. That
 * is the steering the design refuses redirects to prevent, arriving through the front door,
 * so an unusable label yields no URL at all and the reading is `unaddressable`.
 *
 * Deliberately wider than AWS's own rule, which forbids uppercase and underscores: other
 * providers allow both, and rejecting a legitimate bucket would leave this feature
 * permanently blank for it.
 */
const PLAIN_BUCKET = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;

/** A region is interpolated into the same host, and one of its two sources is a response
 *  header off the wire (`x-amz-bucket-region`), so it is held to the kit's one region rule.
 *  Exported because a region this module refuses is also one nothing else should keep: the
 *  caller writes a region back to `BucketRegionCacheService`, which `S3ClientService` reads to
 *  build the *signed* client for every later operation on the bucket. */
export function isPlainRegion(region: string | undefined): boolean {
    return region !== undefined && plainRegion(region) === region;
}

/**
 * The bucket's base URL for an unsigned request, or `''` when the connection cannot be turned
 * into one at all — the caller then reports `unaddressable` and makes no request.
 *
 * An AWS connection never goes through `buildServiceUrl`: the SDK signs against the bucket's
 * *actual* region rather than whatever `serviceEndpoint` holds, so the region has to be
 * resolved first (see `S3LocalService.checkExposure`) and `region` left undefined means there
 * is no host to ask — not a host to guess at.
 */
export function probeBaseUrl(
    connection: { serviceEndpoint?: string; pathStyle?: boolean }, bucket: string, region?: string,
): string {
    if (!PLAIN_BUCKET.test(bucket ?? '')) {
        return '';
    }
    return isAwsConnection(connection.serviceEndpoint)
        ? awsVirtualHost(bucket, region)
        : builtOrNothing(connection.serviceEndpoint, bucket, connection.pathStyle);
}

/**
 * The regional host the SDK would have signed, minus the signature — virtual-hosted, except for
 * a bucket whose name contains a dot.
 *
 * AWS serves `*.s3.<region>.<suffix>`, a wildcard one label deep, so `my.bucket` as a virtual
 * host is `my.bucket.s3.<region>.<suffix>` — two labels, which that certificate does not cover.
 * Both probes would fail the TLS handshake, and a dotted bucket would read "could not be checked"
 * forever rather than ever getting an answer. The SDK falls back to path-style for exactly these
 * names; so does this. Path-style needs no bucket label in the host, so the wildcard covers it.
 *
 * Both spellings compose with the two URL builders below: `listingProbeUrl` appends a query and
 * `objectProbeUrl` appends `/<key>`, which is right for `…/<bucket>` as much as for `…<host>`.
 */
function awsVirtualHost(bucket: string, region?: string): string {
    if (!isPlainRegion(region)) {
        return '';
    }
    const host = awsRegionalHost(region);
    return bucket.includes('.') ? `https://${host}/${bucket}` : `https://${bucket}.${host}`;
}

/**
 * `buildServiceUrl` answers `''` for anything unbuildable and throws only on an explicit
 * non-HTTP protocol; both mean the same thing here.
 *
 * That, with the two label rules above and the hard-coded `https://` of the AWS branch, is
 * what makes spec §4's "a built URL whose origin is not http(s) is unaddressable" true here:
 * neither branch can emit another scheme. A separate origin check over the result had no
 * reachable case left and was removed rather than left untestable — the scheme guard that
 * matters lives where a URL can arrive from somewhere else, in `electron/main/ipc/probe.ts`.
 */
function builtOrNothing(endpoint: string, bucket: string, pathStyle?: boolean): string {
    try {
        return buildServiceUrl(endpoint, bucket, pathStyle);
    } catch {
        return '';
    }
}

/**
 * A `#` or `?` in a key would otherwise truncate the URL into a probe of the bucket root,
 * which on a listable bucket answers 200 and would report every object in it as world-readable.
 */
export function encodeKeyPath(key: string): string {
    return encodePathSegments(key);
}

/** Can a stranger enumerate the bucket? */
export function listingProbeUrl(base: string): string {
    return `${base}?list-type=2&max-keys=1`;
}

/** Can a stranger read this one object? */
export function objectProbeUrl(base: string, key: string): string {
    return `${base}/${encodeKeyPath(key)}`;
}
