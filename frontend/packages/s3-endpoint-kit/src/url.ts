export type Protocol = 'http' | 'https';
export type HostKind = 'ipv4' | 'ipv6' | 'fqdn';

export interface ExtractedParts {
    protocol?: Protocol;        // present only if explicitly provided
    host: string;               // raw host (IPv6 without brackets)
    portStr?: string;
    bracketedIPv6: boolean;     // true if the original host was [v6]
    originalRest: string;       // everything after protocol://, for a few edge checks
}

export function isAllowedProtocol(p?: string): boolean {
    return p === 'http' || p === 'https';
}

export function isValidPort(p?: string): boolean {
    if (!p || !/^\d{1,5}$/.test(p)) return false;
    const n = Number(p);
    return n >= 1 && n <= 65535;
}

/** FQDN or single-label host: labels 1–63 alnum/hyphen, TLD >= 2 chars. */
export function isValidFqdnOrSingleLabelName(host: string): boolean {
    if (host.endsWith('.')) return false;

    const labelRe = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)$/;

    const labels = host.split('.');
    if (labels.length < 2) {
        if (!labelRe.test(host)) return false;
        return host.length >= 2;
    }

    for (const label of labels) {
        if (!labelRe.test(label)) return false;
    }

    const tld = labels[labels.length - 1];
    if (tld.length < 2) return false;

    return true;
}

/** IPv4 dotted-quad. Leading zeros accepted ("01" -> 1). */
export function isValidIPv4(host: string): boolean {
    const octets = host.split('.');
    if (octets.length !== 4) return false;
    for (const o of octets) {
        if (!/^\d+$/.test(o)) return false;
        const n = Number(o);
        if (n < 0 || n > 255) return false;
    }
    return true;
}

/** Compressed (`::`) and full forms. Does NOT accept IPv4-mapped `::ffff:192.0.2.128`. */
export function isValidIPv6(host: string): boolean {
    if (host.length === 0) return false;
    // Brackets are stripped before this is called.
    if (host.startsWith('[') || host.endsWith(']')) return false;

    const parts = host.split('::');
    if (parts.length > 2) return false;

    const head = parts[0] ? parts[0].split(':') : [];
    const tail = parts[1] ? parts[1].split(':') : [];

    const hextetRe = /^[0-9A-Fa-f]{1,4}$/;
    if (head.some(h => h.length === 0 || !hextetRe.test(h))) return false;
    if (tail.some(t => t.length === 0 || !hextetRe.test(t))) return false;

    if (parts.length === 1) {
        return head.length === 8;
    } else {
        const total = head.length + tail.length;
        return total < 8;
    }
}

/** Split `<proto>://rest` if present. A disallowed proto is still returned, so callers can reject it. */
export function splitProtocol(raw: string): { protocol?: Protocol; rest: string } {
    const idx = raw.indexOf('://');
    if (idx === -1) return { rest: raw };
    return { protocol: raw.slice(0, idx).toLowerCase() as Protocol, rest: raw.slice(idx + 3) };
}

/**
 * Split host and optional port: `[v6]:port`, `[v6]`, `host:port`, or `host` (FQDN/IPv4/bare IPv6).
 * Does not strip a path — callers pass a host[:port], not a URL.
 */
export function splitHostPort(rest: string): { host: string; portStr?: string; bracketedIPv6: boolean } {
    if (rest.startsWith('[')) {
        const close = rest.indexOf(']');
        if (close === -1) return { host: rest, bracketedIPv6: true }; // malformed; caller will flag
        const host = rest.slice(1, close);
        const remainder = rest.slice(close + 1);
        if (remainder.startsWith(':')) return { host, portStr: remainder.slice(1), bracketedIPv6: true };
        return { host, bracketedIPv6: true };
    }

    const colonCount = (rest.match(/:/g) || []).length;
    if (colonCount === 1) {
        const idx = rest.lastIndexOf(':');
        return { host: rest.slice(0, idx), portStr: rest.slice(idx + 1), bracketedIPv6: false };
    }
    // No port, or a bare IPv6.
    return { host: rest, bracketedIPv6: false };
}

/** Host kind, without validating it. */
export function guessHostKind(host: string): HostKind {
    const looksIPv4 = /^[0-9.]+$/.test(host) && host.includes('.');
    if (looksIPv4) return 'ipv4';
    const looksIPv6 = host.includes(':') || /^[0-9A-Fa-f:]+$/.test(host);
    if (looksIPv6) return 'ipv6';
    return 'fqdn';
}

/** Extract protocol/host/port. No defaulting, no validation. Expects a host[:port], not a URL with a path. */
export function extractUrlParts(rawInput: string): ExtractedParts {
    const raw = (rawInput ?? '').toString().trim();
    const { protocol, rest } = splitProtocol(raw);
    const { host, portStr, bracketedIPv6 } = splitHostPort(rest);
    return { protocol, host, portStr, bracketedIPv6, originalRest: rest };
}

/** IPv6 with a port must be bracketed: `2001:db8::1:80` is invalid, `[2001:db8::1]:80` is not. */
export function ipv6PortWithoutBrackets(rest: string): boolean {
    return /:/.test(rest) && (rest.match(/:/g) || []).length >= 2 && /:\d{1,5}$/.test(rest) && !rest.startsWith('[');
}

/**
 * Endpoint URL with an explicit port, optionally addressing `bucket`.
 * Returns '' for anything unbuildable, so it can drop straight into a form field.
 * Throws only on an explicit non-HTTP protocol, which is a typo worth surfacing.
 */
export function buildServiceUrl(endpoint: string, bucket?: string, pathStyle?: boolean): string {
    if (!endpoint || typeof endpoint !== 'string') {
        return '';
    }

    const { protocol: maybeProto, host, portStr, bracketedIPv6, originalRest } = extractUrlParts(endpoint.trim());

    const protocol: Protocol = isAllowedProtocol(maybeProto) ? maybeProto! : 'https';
    if (maybeProto && !isAllowedProtocol(maybeProto)) {
        throw new Error(`Invalid protocol: ${maybeProto}`);
    }

    const kind = guessHostKind(host);
    switch (kind) {
        case 'ipv6': {
            if ((maybeProto && !bracketedIPv6) || ipv6PortWithoutBrackets(originalRest)) {
                return '';
            }
            if (!isValidIPv6(host)) {
                return '';
            }
            break;
        }
        case 'ipv4': {
            if (!isValidIPv4(host)) {
                return '';
            }
            break;
        }
        case 'fqdn': {
            if (!isValidFqdnOrSingleLabelName(host)) {
                return '';
            }
            break;
        }
    }

    let port: number;
    if (portStr !== undefined && portStr !== '') {
        if (!isValidPort(portStr)) return '';
        port = Number(portStr);
    } else {
        port = protocol === 'https' ? 443 : 80;
    }

    const hostForUrl = kind === 'ipv6' ? `[${host}]` : host;

    if (!bucket) {
        return `${protocol}://${hostForUrl}:${port}`;
    }

    // An IP host cannot serve virtual-host style.
    if (!pathStyle && (kind === 'ipv4' || kind === 'ipv6')) {
        return '';
    }

    if (pathStyle) {
        return `${protocol}://${hostForUrl}:${port}/${bucket}`;
    } else {
        return `${protocol}://${bucket}.${hostForUrl}:${port}`;
    }
}

/**
 * STS endpoint used when none is configured. AWS's own for an AWS (or blank) service
 * endpoint; otherwise the service endpoint itself, which is where MinIO and Ceph RGW
 * answer STS. AWS's STS knows nothing of another server's users, so it is never right there.
 */
export function defaultStsEndpoint(serviceEndpoint: string): string {
    if (!targetsAws(serviceEndpoint)) {
        let own = '';
        try { own = buildServiceUrl(serviceEndpoint); } catch { /* a bad scheme: fall through */ }
        if (own) return own;
    }
    const proto = (serviceEndpoint ?? '').startsWith('http://') ? 'http' : 'https';
    return `${proto}://sts.amazonaws.com`;
}

/** Label-boundary match, not substring: `wasabisys.com.attacker.com` is not under `wasabisys.com`. */
export function hostSuffixMatches(host: string, suffix: string): boolean {
    return host === suffix || host.endsWith('.' + suffix);
}

/** Whether a connection with this service endpoint talks to AWS: a blank endpoint is AWS's global one. */
export function targetsAws(serviceEndpoint: string | null | undefined): boolean {
    return !serviceEndpoint?.trim() || isAwsEndpoint(serviceEndpoint);
}

/** amazonaws.com or a subdomain of it (label boundary — see hostSuffixMatches). */
export function isAwsEndpoint(endpoint: string): boolean {
    return hostSuffixMatches(extractUrlParts(endpoint).host.toLowerCase(), 'amazonaws.com');
}

// sts.<r>, sts-fips.<r>, and a VPC interface's <id>.sts.<r>.vpce.
const AWS_REGIONAL_STS_HOST = /(?:^|\.)sts(?:-fips)?\.([a-z]{2}(?:-[a-z]+)+-\d+)\.(?:vpce\.)?amazonaws\.com$/;

/**
 * The region an AssumeRole request to `stsEndpoint` is signed for. A regional, FIPS or VPC
 * STS host names its own; AWS's global host, and any other host fronting AWS for an AWS
 * connection (a proxy), signs as us-east-1; another server's own STS (MinIO, Ceph) checks
 * the signature against its region, which is the connection's.
 */
export function stsSigningRegion(stsEndpoint: string, serviceEndpoint: string, connectionRegion?: string): string {
    const regional = AWS_REGIONAL_STS_HOST.exec(extractUrlParts(stsEndpoint).host.toLowerCase());
    if (regional) return regional[1];
    if (isAwsEndpoint(stsEndpoint) || targetsAws(serviceEndpoint)) return 'us-east-1';
    return connectionRegion?.trim() || 'us-east-1';
}

// s3.<r>, s3-<r>, s3.dualstack.<r>, s3-fips.<r>, s3-fips.dualstack.<r>, and a VPC interface's
// <id>.s3.<r>.vpce, each optionally under a bucket label.
const AWS_REGIONAL_HOST = /(?:^|\.)s3(?:-fips)?[.-](?:dualstack\.)?([a-z]{2}(?:-[a-z]+)+-\d+)\.(?:vpce\.)?amazonaws\.com$/;
// The regionless hosts S3 serves from us-east-1, optionally under a bucket label.
const AWS_GLOBAL_HOST = /(?:^|\.)s3(?:-external-1)?\.amazonaws\.com$/;

/**
 * The region an AWS endpoint's host names, `us-east-1` for S3's regionless global hosts, or
 * undefined for a host that names none it can read (Transfer Acceleration) or is not AWS.
 */
export function awsEndpointRegion(endpoint: string): string | undefined {
    const host = extractUrlParts(endpoint).host.toLowerCase();
    const regional = AWS_REGIONAL_HOST.exec(host);
    if (regional) {
        return regional[1];
    }
    return AWS_GLOBAL_HOST.test(host) ? 'us-east-1' : undefined;
}

/**
 * Which AWS partition a region belongs to. Bucket names are unique per partition rather than
 * across them, and each partition serves S3 under its own suffix (`awsHostSuffix`).
 */
export function awsPartition(region: string): string {
    if (region?.startsWith('cn-')) {
        return 'aws-cn';
    }
    if (region?.startsWith('us-gov-')) {
        return 'aws-us-gov';
    }
    if (region?.startsWith('eusc-')) {
        return 'aws-eusc';
    }
    return 'aws';
}

/**
 * The DNS suffix a partition serves S3 under, per the SDK's own `partitions.json`.
 *
 * Two differ from the commercial one: China (`cn-*`) is served under `amazonaws.com.cn`, and
 * the EU Sovereign Cloud (`eusc-*`) under `amazonaws.eu`. A host built on `amazonaws.com` for
 * either is not the user's. GovCloud keeps the commercial suffix (`s3.us-gov-west-1.amazonaws.com`);
 * only its region label sets it apart.
 *
 * The four ISO partitions (`us-iso-*`, `us-isob-*`, `eu-isoe-*`, `us-isof-*`) are knowingly
 * left on the commercial suffix. They are air-gapped networks, unreachable from a browser on
 * the public internet at all, so the right host there would still answer nothing.
 */
export function awsHostSuffix(region: string): string {
    switch (awsPartition(region)) {
        case 'aws-cn':
            return 'amazonaws.com.cn';
        case 'aws-eusc':
            return 'amazonaws.eu';
        default:
            return 'amazonaws.com';
    }
}

/** S3's regional host for `region` in its own partition: `s3.<region>.<suffix>`. */
export function awsRegionalHost(region: string): string {
    return `s3.${region}.${awsHostSuffix(region)}`;
}
