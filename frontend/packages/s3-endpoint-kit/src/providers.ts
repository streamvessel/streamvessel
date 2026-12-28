/**
 * Two tables, deliberately not merged: `PROVIDER_TEMPLATE_MAP` (form defaults, keyed by
 * `ProviderId`) and `PROVIDER_HOST_PATTERNS` (host grammar, keyed by `KnownProviderId`).
 * Merging makes `hostSuffix`/`canonicalLeading` optional, and a new provider then compiles
 * clean with no host grammar and silently stops being detected.
 */
import { extractUrlParts, hostSuffixMatches } from './url';

/** Storage providers this registry knows about. */
export type ProviderId = 'aws' | 'r2' | 'b2' | 'minio' | 'ceph' | 'wasabi' | 'do_spaces' | 'other';

export interface ProviderTemplate {
    id: ProviderId;
    label: string;
    /** Host shape shown as the endpoint placeholder; never prefilled. */
    endpointExample?: string;
    requiresEndpoint: boolean;
    defaultPathStyle: boolean;
    defaultRegion?: string;
    supportsAssumeRole: boolean;
    /** Assume role names a role: AWS's IAM roles, Ceph RGW's own. MinIO's AssumeRole takes none. */
    roleArnRequired: boolean;
    /**
     * False where the provider documents no bucket versioning. R2: `GetBucketVersioning` and
     * `PutBucketVersioning` are not implemented (developers.cloudflare.com/r2/api/s3/api/, 2026-11-10).
     */
    bucketVersioning: boolean;
}

const PROVIDER_TEMPLATE_MAP: Record<ProviderId, ProviderTemplate> = {
    aws:       { id: 'aws',       label: 'AWS',           requiresEndpoint: false, defaultPathStyle: false, defaultRegion: 'us-east-1', supportsAssumeRole: true,  roleArnRequired: true, bucketVersioning: true },
    r2:        { id: 'r2',        label: 'Cloudflare R2', requiresEndpoint: true,  defaultPathStyle: false, supportsAssumeRole: false, roleArnRequired: false, bucketVersioning: false, endpointExample: '<account-id>.r2.cloudflarestorage.com' },
    b2:        { id: 'b2',        label: 'Backblaze B2',  requiresEndpoint: true,  defaultPathStyle: false, supportsAssumeRole: false, roleArnRequired: false, bucketVersioning: true, endpointExample: 's3.<region>.backblazeb2.com' },
    minio:     { id: 'minio',     label: 'MinIO',         requiresEndpoint: true,  defaultPathStyle: true,  supportsAssumeRole: true,  roleArnRequired: false, bucketVersioning: true },
    ceph:      { id: 'ceph',      label: 'Ceph',          requiresEndpoint: true,  defaultPathStyle: true,  supportsAssumeRole: true,  roleArnRequired: true, bucketVersioning: true },
    wasabi:    { id: 'wasabi',    label: 'Wasabi',        requiresEndpoint: true,  defaultPathStyle: false, supportsAssumeRole: false, roleArnRequired: false, bucketVersioning: true, endpointExample: 's3.<region>.wasabisys.com' },
    do_spaces: { id: 'do_spaces', label: 'DO Spaces',     requiresEndpoint: true,  defaultPathStyle: false, supportsAssumeRole: false, roleArnRequired: false, bucketVersioning: true, endpointExample: '<region>.digitaloceanspaces.com' },
    other:     { id: 'other',     label: 'Other…',        requiresEndpoint: true,  defaultPathStyle: true,  supportsAssumeRole: true,  roleArnRequired: false, bucketVersioning: true },
};

export const PROVIDER_TEMPLATES: readonly ProviderTemplate[] = [
    PROVIDER_TEMPLATE_MAP.aws,
    PROVIDER_TEMPLATE_MAP.r2,
    PROVIDER_TEMPLATE_MAP.b2,
    PROVIDER_TEMPLATE_MAP.minio,
    PROVIDER_TEMPLATE_MAP.ceph,
    PROVIDER_TEMPLATE_MAP.wasabi,
    PROVIDER_TEMPLATE_MAP.do_spaces,
    PROVIDER_TEMPLATE_MAP.other,
];

export function getProviderTemplate(id: ProviderId): ProviderTemplate {
    return PROVIDER_TEMPLATE_MAP[id] ?? PROVIDER_TEMPLATE_MAP.aws;
}

// ── host grammar ──────────────────────────────────────────────────────────────

/** Providers with a recognisable host. `minio`/`ceph`/`other` are self-hosted or unknown by nature. */
export type KnownProviderId = Exclude<ProviderId, 'minio' | 'ceph' | 'other'>;

/** Matches one host label: a fixed set of allowed values, or a pattern. */
type LabelMatcher = ReadonlySet<string> | RegExp;

const ANY_LABEL = /.*/;          // region/account label we don't constrain
const S3 = /^s3$/;
const DUALSTACK = /^dualstack$/;

export interface ProviderHostPattern {
    id: KnownProviderId;
    /** Host must equal this or be a subdomain of it. */
    hostSuffix: string;
    /**
     * Label shapes that may precede `hostSuffix` on a canonical (bucket-less) host. Anything
     * else is assumed to carry a bucket in its leftmost label.
     */
    canonicalLeading: readonly (readonly LabelMatcher[])[];
}

// Source: https://docs.digitalocean.com/products/spaces/details/availability/
const DO_REGIONS = new Set(['nyc3', 'sfo3', 'sgp1', 'fra1', 'ams3', 'syd1', 'tor1', 'blr1']);

// No `s3-website`: those hosts serve static content, not the S3 API, so "correcting" one
// yields a connection that can never test successfully.
const AWS_RESERVED_LEFTMOST = new Set(['s3', 's3-fips', 's3-accelerate']);

export const PROVIDER_HOST_PATTERNS: Readonly<Record<KnownProviderId, ProviderHostPattern>> = {
    aws: {
        id: 'aws',
        hostSuffix: 'amazonaws.com',
        canonicalLeading: [
            [AWS_RESERVED_LEFTMOST],                    // s3.amazonaws.com
            [AWS_RESERVED_LEFTMOST, ANY_LABEL],         // s3.<region>.amazonaws.com
            [S3, DUALSTACK, ANY_LABEL],                 // s3.dualstack.<region>.amazonaws.com
        ],
    },
    do_spaces: {
        id: 'do_spaces',
        hostSuffix: 'digitaloceanspaces.com',
        canonicalLeading: [
            [DO_REGIONS],                               // nyc3.digitaloceanspaces.com
        ],
    },
    r2: {
        id: 'r2',
        hostSuffix: 'r2.cloudflarestorage.com',
        canonicalLeading: [
            [/^[a-f0-9]{32}$/],                         // <account>.r2.cloudflarestorage.com
        ],
    },
    b2: {
        id: 'b2',
        hostSuffix: 'backblazeb2.com',
        canonicalLeading: [
            [S3, ANY_LABEL],                            // s3.<region>.backblazeb2.com
        ],
    },
    wasabi: {
        id: 'wasabi',
        hostSuffix: 'wasabisys.com',
        canonicalLeading: [
            [S3],                                       // s3.wasabisys.com
            [S3, ANY_LABEL],                            // s3.<region>.wasabisys.com
        ],
    },
};

const PROVIDER_HOST_PATTERN_LIST: readonly ProviderHostPattern[] = Object.values(PROVIDER_HOST_PATTERNS);

function matchesLabel(matcher: LabelMatcher, label: string): boolean {
    return matcher instanceof RegExp ? matcher.test(label) : matcher.has(label);
}

/** True iff `host` is a canonical region/account endpoint for `pattern` (no bucket label in front). */
export function isCanonicalHost(host: string, pattern: ProviderHostPattern): boolean {
    if (!hostSuffixMatches(host, pattern.hostSuffix)) return false;
    const labels = host.split('.');
    const leading = labels.slice(0, labels.length - pattern.hostSuffix.split('.').length);
    return pattern.canonicalLeading.some(shape =>
        shape.length === leading.length
        && shape.every((matcher, i) => matchesLabel(matcher, leading[i])),
    );
}

/**
 * Provider id from an endpoint host. 'aws' when empty, 'other' when nothing matches.
 * Expects a host[:port], not a URL with a path — see `extractUrlParts`.
 */
export function inferProviderFromEndpoint(endpoint: string | undefined | null): ProviderId {
    if (!endpoint) return 'aws';
    const lowerHost = extractUrlParts(endpoint).host.toLowerCase();
    const match = PROVIDER_HOST_PATTERN_LIST.find(p => hostSuffixMatches(lowerHost, p.hostSuffix));
    return match ? match.id : 'other';
}

/**
 * True when the endpoint's provider is known to have no bucket versioning. Only a known provider
 * counts: an unknown host may well have it.
 */
export function providerLacksVersioning(endpoint: string | undefined | null): boolean {
    return !getProviderTemplate(inferProviderFromEndpoint(endpoint)).bucketVersioning;
}
