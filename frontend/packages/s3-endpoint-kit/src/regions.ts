/**
 * Where a provider can be asked to put a bucket. No provider lists its regions to an ordinary
 * key (AWS's `ListRegions` needs an account permission most keys lack), so the lists are kept
 * here; a region they do not name can still be typed.
 */
import { extractUrlParts, awsEndpointRegion, targetsAws } from './url';
import { plainRegion } from './region';
import { inferProviderFromEndpoint, isCanonicalHost, KnownProviderId, PROVIDER_HOST_PATTERNS } from './providers';

export interface RegionChoice {
    /** What the provider is sent as the `LocationConstraint`; '' for "let the provider pick". */
    id: string;
    name: string;
}

// The commercial `aws` partition of the SDK's `partitions.json` (@aws-sdk/util-endpoints),
// without `aws-global`, which is no place a bucket can be.
export const AWS_S3_REGIONS: readonly RegionChoice[] = [
    { id: 'us-east-1', name: 'US East (N. Virginia)' },
    { id: 'us-east-2', name: 'US East (Ohio)' },
    { id: 'us-west-1', name: 'US West (N. California)' },
    { id: 'us-west-2', name: 'US West (Oregon)' },
    { id: 'af-south-1', name: 'Africa (Cape Town)' },
    { id: 'ap-east-1', name: 'Asia Pacific (Hong Kong)' },
    { id: 'ap-east-2', name: 'Asia Pacific (Taipei)' },
    { id: 'ap-northeast-1', name: 'Asia Pacific (Tokyo)' },
    { id: 'ap-northeast-2', name: 'Asia Pacific (Seoul)' },
    { id: 'ap-northeast-3', name: 'Asia Pacific (Osaka)' },
    { id: 'ap-south-1', name: 'Asia Pacific (Mumbai)' },
    { id: 'ap-south-2', name: 'Asia Pacific (Hyderabad)' },
    { id: 'ap-southeast-1', name: 'Asia Pacific (Singapore)' },
    { id: 'ap-southeast-2', name: 'Asia Pacific (Sydney)' },
    { id: 'ap-southeast-3', name: 'Asia Pacific (Jakarta)' },
    { id: 'ap-southeast-4', name: 'Asia Pacific (Melbourne)' },
    { id: 'ap-southeast-5', name: 'Asia Pacific (Malaysia)' },
    { id: 'ap-southeast-6', name: 'Asia Pacific (New Zealand)' },
    { id: 'ap-southeast-7', name: 'Asia Pacific (Thailand)' },
    { id: 'ca-central-1', name: 'Canada (Central)' },
    { id: 'ca-west-1', name: 'Canada West (Calgary)' },
    { id: 'eu-central-1', name: 'Europe (Frankfurt)' },
    { id: 'eu-central-2', name: 'Europe (Zurich)' },
    { id: 'eu-north-1', name: 'Europe (Stockholm)' },
    { id: 'eu-south-1', name: 'Europe (Milan)' },
    { id: 'eu-south-2', name: 'Europe (Spain)' },
    { id: 'eu-west-1', name: 'Europe (Ireland)' },
    { id: 'eu-west-2', name: 'Europe (London)' },
    { id: 'eu-west-3', name: 'Europe (Paris)' },
    { id: 'il-central-1', name: 'Israel (Tel Aviv)' },
    { id: 'me-central-1', name: 'Middle East (UAE)' },
    { id: 'me-south-1', name: 'Middle East (Bahrain)' },
    { id: 'mx-central-1', name: 'Mexico (Central)' },
    { id: 'sa-east-1', name: 'South America (São Paulo)' },
];

// Source: https://developers.cloudflare.com/r2/learning/data-location/ — a hint, not a
// guarantee, and left out R2 places the bucket near whoever made the request.
export const R2_LOCATION_HINTS: readonly RegionChoice[] = [
    { id: '', name: 'Automatic' },
    { id: 'wnam', name: 'Western North America' },
    { id: 'enam', name: 'Eastern North America' },
    { id: 'weur', name: 'Western Europe' },
    { id: 'eeur', name: 'Eastern Europe' },
    { id: 'apac', name: 'Asia-Pacific' },
    { id: 'oc', name: 'Oceania' },
];

/**
 * The canonical host an endpoint ends in, as `PROVIDER_HOST_PATTERNS` describes it, read from
 * the right so a bucket label left in front does not hide it: its labels before the suffix.
 */
function canonicalLabels(host: string, id: KnownProviderId): string[] | undefined {
    const pattern = PROVIDER_HOST_PATTERNS[id];
    const labels = host.split('.');
    const leading = labels.length - pattern.hostSuffix.split('.').length;
    for (const length of [2, 1]) {
        const tail = labels.slice(leading - length, leading);
        if (leading - length >= 0 && isCanonicalHost(`${tail.join('.')}.${pattern.hostSuffix}`, pattern)) {
            return tail;
        }
    }
    return undefined;
}

// Providers the connection form has no preset for, whose host still names the region. Mirrors
// the server's EndpointRegions, with the same host cases in regions.spec.ts. A bucket label may sit in
// front; "s3" there is a bucket called s3, not a region.
const BUCKET = '^(?:.+\\.)?';
const LABEL = '([a-z0-9-]+)';
const REGION_IN_HOST: readonly RegExp[] = [
    new RegExp(`${BUCKET}s3api-${LABEL}\\.runpod\\.io$`),                              // RunPod
    new RegExp(`${BUCKET}compat\\.objectstorage\\.${LABEL}\\.oraclecloud\\.com$`), // Oracle OCI
    new RegExp(`${BUCKET}${LABEL}\\.s3\\.synologyc2\\.net$`),                         // Synology C2
    new RegExp(`${BUCKET}s3\\.${LABEL}\\.(?:io\\.|perf\\.)?cloud\\.ovh\\.(?:net|us)$`), // OVHcloud
];

/**
 * The region an endpoint's host names, for the providers whose host does: AWS, Backblaze B2
 * (`s3.<region>`), Wasabi (`s3.<region>`, the bare `s3` being us-east-1), DigitalOcean Spaces
 * (`<region>`), RunPod, Oracle OCI, Synology C2 and OVHcloud. Undefined for any other host, and
 * for one of theirs that names no region (AWS Transfer Acceleration). Device connections sign
 * for it first when no region was typed; bucket creation shows it for the providers it offers.
 */
export function endpointRegion(endpoint: string): string | undefined {
    if (!endpoint) return undefined;
    const host = extractUrlParts(endpoint).host.toLowerCase();
    const provider = inferProviderFromEndpoint(host);
    if (provider === 'aws') {
        return awsEndpointRegion(endpoint);
    }
    if (provider !== 'b2' && provider !== 'wasabi' && provider !== 'do_spaces') {
        for (const pattern of REGION_IN_HOST) {
            const m = pattern.exec(host);
            if (m) return m[1] === 's3' ? undefined : plainRegion(m[1]);
        }
        return undefined;
    }
    const labels = canonicalLabels(host, provider);
    if (!labels) return undefined;
    const region = labels[labels.length - 1];
    // The bare Wasabi host serves us-east-1; `s3.s3.wasabisys.com` is a bucket called s3 in front
    // of it, not region s3.
    if (region === 's3') {
        return provider === 'wasabi' ? 'us-east-1' : undefined;
    }
    return plainRegion(region);
}

/**
 * The region a connection is first signed for, the one rule every device call shares (as the server's
 * custom endpoints do): the region the user typed, else off AWS the region the endpoint's host
 * names, else us-east-1. On AWS a connection without one starts at us-east-1 and the SDK follows
 * AWS's own redirects.
 */
export function startingRegion(serviceEndpoint: string | null | undefined, typedRegion?: string | null): string {
    const typed = typedRegion?.trim();
    if (typed) return typed;
    return (!targetsAws(serviceEndpoint) && endpointRegion(serviceEndpoint ?? '')) || 'us-east-1';
}
