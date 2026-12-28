import { extractUrlParts, guessHostKind, isAwsEndpoint, isValidIPv4 } from '@stream-vessel/s3-endpoint-kit';
import { usesAssumeRole } from './assume-role';
import { isLocalAddress } from '../../../utils/local-address';

/**
 * What kind of host a connection talks to, never the host itself: analytics may learn that a
 * failure was on a private IP, not which one.
 */
export type EndpointKind =
    | 'aws' | 'public_name' | 'private_name' | 'ip_private' | 'ip_public' | 'localhost' | 'none';

const PRIVATE_SUFFIXES = ['.local', '.lan', '.internal', '.home', '.home.arpa'];

/** Beyond `isLocalAddress`'s RFC 1918 set, which guards plain http and so stays narrow. */
function ipv4Kind(host: string): EndpointKind {
    const [a, b] = host.split('.').map(Number);
    if (a === 127) return 'localhost';
    const isPrivate = isLocalAddress(host) || a === 0
        || (a === 169 && b === 254)          // link-local
        || (a === 100 && b >= 64 && b <= 127); // carrier-grade NAT, also Tailscale
    return isPrivate ? 'ip_private' : 'ip_public';
}

function ipv6Kind(host: string): EndpointKind {
    const lower = host.toLowerCase();
    if (lower === '::1') return 'localhost';
    // fc00::/7 unique local, fe80::/10 link-local.
    return /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) ? 'ip_private' : 'ip_public';
}

/** Blank is `none`: the provider's default endpoint, which for an S3 connection is AWS. */
export function endpointKind(endpoint: string | null | undefined): EndpointKind {
    if (!endpoint?.trim()) return 'none';
    if (isAwsEndpoint(endpoint)) return 'aws';
    const host = extractUrlParts(endpoint).host.toLowerCase().replace(/\.$/, '');
    const kind = guessHostKind(host);
    if (kind === 'ipv4') return isValidIPv4(host) ? ipv4Kind(host) : 'public_name';
    if (kind === 'ipv6') return ipv6Kind(host);
    if (host === 'localhost' || host.endsWith('.localhost')) return 'localhost';
    if (!host.includes('.') || PRIVATE_SUFFIXES.some(suffix => host.endsWith(suffix))) return 'private_name';
    return 'public_name';
}

/** The scheme the request goes out with: the endpoint's own, else https, as `buildServiceUrl` does. */
export function endpointScheme(endpoint: string | null | undefined): 'http' | 'https' {
    if (!endpoint?.trim()) return 'https';
    return extractUrlParts(endpoint).protocol === 'http' ? 'http' : 'https';
}

/** GA4 parameters a connection test reports, failed or not, so a failure rate can be computed. */
export interface ConnectionTestDimensions {
    assume_role: boolean;
    scoped: boolean;
    path_style: boolean;
    endpoint_kind: EndpointKind;
    scheme: 'http' | 'https';
    /** The test the dialog runs on its own when it opens a saved connection. */
    auto: boolean;
}

export function connectionTestDimensions(
    connection: { serviceEndpoint?: string; bucketPath?: string; pathStyle?: boolean; assumeRole?: boolean; roleArn?: string },
    auto: boolean,
): ConnectionTestDimensions {
    return {
        assume_role: usesAssumeRole(connection),
        scoped: !!connection?.bucketPath,
        path_style: !!connection?.pathStyle,
        endpoint_kind: endpointKind(connection?.serviceEndpoint),
        scheme: endpointScheme(connection?.serviceEndpoint),
        auto,
    };
}
