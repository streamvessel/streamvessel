import { extractUrlParts, hostSuffixMatches, isValidIPv4 } from './url';
import { parseBucketPath } from './bucket-path';
import { isCanonicalHost, PROVIDER_HOST_PATTERNS, ProviderHostPattern, ProviderId } from './providers';

export type DetectedBucketStyle = 'virtual' | 'path';

export interface EndpointBucketDetection {
    /** Endpoint with the bucket portion removed. Preserves the scheme the user typed (or its absence). */
    correctedEndpoint: string;
    /** The bucket name extracted from the host (virtual) or path (path-style). */
    extractedBucket: string;
    /** Where the bucket was found. */
    style: DetectedBucketStyle;
}

// The regex caps length at 63 (1 + 61 + 1), so only the lower bound needs its own check.
const BUCKET_NAME_RE = /^[a-z0-9](?:[a-z0-9.-]{1,61}[a-z0-9])?$/;

/**
 * Precision-first: a false positive silently rewrites the endpoint the user typed behind a
 * one-click button, while a miss just means they fix the field by hand. Do NOT merge with a
 * save-gating bucket-name validator, which needs the opposite bias — the concrete divergence
 * is `xn--`, banned by AWS but possibly legal on MinIO/R2/self-hosted.
 */
function isConfidentBucketName(candidate: string): boolean {
    if (!BUCKET_NAME_RE.test(candidate)) return false;
    if (candidate.length < 3) return false;
    if (candidate.includes('..')) return false;
    if (candidate.startsWith('xn--')) return false;
    if (isValidIPv4(candidate)) return false;
    return true;
}

interface ParsedEndpoint {
    scheme: string;       // 'http://' | 'https://' | ''
    host: string;         // lowercased, port stripped
    originalHost: string; // original case, for bucket-name validation
    portSuffix: string;   // ':9000' or ''
    path: string;         // everything after the host, or '' (no path)
}

function parseEndpoint(input: string): ParsedEndpoint | null {
    const trimmed = input.trim();
    if (!trimmed) return null;
    let scheme = '';
    let rest = trimmed;
    const schemeMatch = /^(https?:)\/\//i.exec(trimmed);
    if (schemeMatch) {
        scheme = schemeMatch[0].toLowerCase();
        rest = trimmed.slice(schemeMatch[0].length);
    } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
        return null;
    }
    const firstSlash = rest.indexOf('/');
    const hostPort = firstSlash === -1 ? rest : rest.slice(0, firstSlash);
    if (!hostPort) return null;
    const { host: originalHost } = extractUrlParts(hostPort);
    return {
        scheme,
        host: originalHost.toLowerCase(),
        originalHost,
        portSuffix: hostPort.slice(originalHost.length),
        path: firstSlash === -1 ? '' : rest.slice(firstSlash + 1),
    };
}

function stripLeftmostLabel(host: string): string {
    const idx = host.indexOf('.');
    return idx === -1 ? '' : host.slice(idx + 1);
}

export function detectBucketInEndpoint(
    endpoint: string,
    providerId: ProviderId,
): EndpointBucketDetection | null {
    // Self-hosted providers (minio, ceph, other) have no host grammar, so nothing to detect.
    const pattern = (PROVIDER_HOST_PATTERNS as Partial<Record<ProviderId, ProviderHostPattern>>)[providerId];
    if (!pattern) return null;

    const parsed = parseEndpoint(endpoint);
    if (!parsed) return null;
    if (!hostSuffixMatches(parsed.host, pattern.hostSuffix)) return null;

    // Style is decided by the host shape, not by path presence — deciding on path-presence
    // would miss `<bucket>.<canonical-host>/<key>`, the shape the S3 console's "Copy URL" emits.
    if (isCanonicalHost(parsed.host, pattern)) {
        // '', '/' and '///' all split to '', which the bucket check rejects.
        const firstSegment = parsed.path.split('/')[0];
        if (!isConfidentBucketName(firstSegment)) return null;
        return {
            correctedEndpoint: parsed.scheme + parsed.host + parsed.portSuffix,
            extractedBucket: firstSegment,
            style: 'path',
        };
    }

    // Virtual-hosted: original-case label so an uppercase bucket rejects.
    const leftmost = parsed.originalHost.split('.')[0];
    const remaining = stripLeftmostLabel(parsed.host);
    if (!isCanonicalHost(remaining, pattern)) return null;
    if (!isConfidentBucketName(leftmost)) return null;
    return {
        correctedEndpoint: parsed.scheme + remaining + parsed.portSuffix,
        extractedBucket: leftmost,
        style: 'virtual',
    };
}

export interface TestResponseEnvelope {
    /** HTTP response headers, keys lowercased. */
    headers: Record<string, string>;
    /** Set on error responses; the `Code` from the parsed XML error body. */
    errorCode?: string;
    /** Set on error responses; the `Resource` path from the parsed XML error body. */
    errorResource?: string;
}

const BUCKET_SCOPED_ERROR_CODES = new Set(['NoSuchBucket', 'PermanentRedirect', 'AccessDenied']);

export function inspectTestResponseForBucketScope(
    envelope: TestResponseEnvelope,
    endpoint: string,
    providerId: ProviderId,
): EndpointBucketDetection | null {
    const headerFire = !!envelope.headers['x-amz-bucket-region'];
    const errorFire = BUCKET_SCOPED_ERROR_CODES.has(envelope.errorCode)
        && /^\/[^/]+/.test(envelope.errorResource ?? '');
    if (!headerFire && !errorFire) return null;
    return detectBucketInEndpoint(endpoint, providerId);
}

/**
 * True when a *different* bucket is already typed in. Routed through `parseBucketPath` so
 * `s3://mybucket` and `/mybucket` compare equal to `mybucket` rather than reading as a conflict.
 */
export function conflictsWithTypedBucket(
    existingBucketPath: string | null | undefined,
    detection: EndpointBucketDetection,
): boolean {
    const typed = parseBucketPath(existingBucketPath ?? '').bucket;
    return !!typed && typed !== detection.extractedBucket;
}
