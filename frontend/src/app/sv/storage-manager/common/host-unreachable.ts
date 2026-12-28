import { buildServiceUrl, defaultStsEndpoint, getProviderTemplate, isAwsEndpoint, parseBucketPath, ProviderId } from '@stream-vessel/s3-endpoint-kit';

export interface HostUnreachable {
    variant: 'endpoint' | 'sts' | 'aws';
    /** Bare origin to open, or null when there is nothing worth opening. */
    url: string | null;
    /**
     * The request went to bucket.host on a self-hosted server, which rarely has the wildcard
     * DNS for it: offer to switch to path style. A saved connection keeps the addressing it was
     * stored with, so "Other…" defaulting to path style does not reach it.
     */
    tryPathStyle?: true;
}

/** Never fullUrl/resolvedUrl: they embed a literal ${bucket} and would open a host that does not exist. */
function origin(endpoint: string, bucket?: string): string | null {
    if (!endpoint?.trim()) return null;
    try {
        return buildServiceUrl(endpoint, bucket) || null;
    } catch {
        return null;
    }
}

export function hostUnreachable(
    err: any,
    form: { serviceEndpoint?: string; stsEndpoint?: string; bucketPath?: string; pathStyle?: boolean; provider?: ProviderId },
): HostUnreachable | null {
    const assumeRolePhase = err?.phase === 'assume-role';
    const unreachable = err?.name === 'HostNameError' || (err?.name === 'TypeError' && assumeRolePhase);
    if (!unreachable) return null;

    if (assumeRolePhase) {
        const sts = form?.stsEndpoint?.trim() || defaultStsEndpoint(form?.serviceEndpoint ?? '');
        if (isAwsEndpoint(sts)) return { variant: 'aws', url: null };
        return { variant: 'sts', url: origin(sts) };
    }

    const endpoint = form?.serviceEndpoint ?? '';
    // Blank means AWS, and so does an explicit FIPS/dual-stack/VPC address — opening AWS's
    // own host tells the user nothing that connectivity or a firewall would not.
    if (!endpoint.trim() || isAwsEndpoint(endpoint)) return { variant: 'aws', url: null };

    // Virtual-host addressing sends the request to bucket.host, so that — not the service
    // origin — is the host that failed and the only one where a certificate can be accepted.
    const bucket = parseBucketPath(form?.bucketPath).bucket;
    const virtualHost = !!bucket && !form?.pathStyle;
    const url = (virtualHost ? origin(endpoint, bucket) : null) ?? origin(endpoint);
    if (!url) return { variant: 'aws', url: null };
    // A provider that defaults to path style is a self-hosted one (MinIO, Ceph, "Other…").
    return virtualHost && form?.provider && getProviderTemplate(form.provider).defaultPathStyle
        ? { variant: 'endpoint', url, tryPathStyle: true }
        : { variant: 'endpoint', url };
}
