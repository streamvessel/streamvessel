import {
    defaultStsEndpoint,
    extractUrlParts,
    guessHostKind,
    isAllowedProtocol,
    isAwsEndpoint,
    Protocol,
    targetsAws,
} from '@stream-vessel/s3-endpoint-kit';
import { S3Connection } from '../service/dto/S3Connection';
import { Connection, ConnectionTypeEnum, isAzureBlobConnection, isS3Connection, isWebDavConnection }
    from '../service/dto/connection';
import { webDavOrigins } from '../connectors/webdav/webdav-origins';
import { azureOrigins } from '../connectors/azure/azure-endpoint';

/**
 * Chrome match-pattern origins for the hosts a connection will reach (chrome.permissions).
 * Match patterns carry no port — they match any port — so the port is dropped deliberately.
 */
export function connectionToOrigins(connection: S3Connection): string[] {
    const endpoint = (connection.serviceEndpoint ?? '').trim();

    // One pattern covers s3.<region>, virtual-host <bucket>.s3.<region>, and sts.amazonaws.com.
    const onAws = targetsAws(endpoint);
    const origins: string[] = onAws ? ['https://*.amazonaws.com/*'] : [...hostMatchPatterns(endpoint)];

    // Assume-role also needs the STS host, unless the AWS wildcard above already covers it.
    if (connection.assumeRole) {
        const sts = connection.stsEndpoint && connection.stsEndpoint.trim()
            ? connection.stsEndpoint
            : defaultStsEndpoint(endpoint);
        if (!(onAws && isAwsEndpoint(sts))) {
            for (const p of hostMatchPatterns(sts)) {
                if (!origins.includes(p)) origins.push(p);
            }
        }
    }

    return origins;
}

/**
 * Origins for the host a backend-minted URL points at. The URL is reduced to a host first:
 * a full URL run through `isAwsEndpoint` stops matching AWS.
 */
export function presignedUrlToOrigins(url: string): string[] {
    const host = webUrlHost(url);
    if (!host) return [];
    return isAwsEndpoint(host) ? ['https://*.amazonaws.com/*'] : hostMatchPatterns(host);
}

/** Scheme and host of an http(s) URL; empty for anything else, a `blob:` URL included. */
function webUrlHost(url: string): string {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
        return parsed.hostname ? `${parsed.protocol}//${parsed.hostname}` : '';
    } catch {
        return '';
    }
}

/** Human-readable host label for the priming dialog. */
export function endpointHostLabel(endpoint: string): string {
    const trimmed = (endpoint ?? '').trim();
    if (!trimmed || isAwsEndpoint(trimmed)) {
        return 'amazonaws.com';
    }
    const { host } = extractUrlParts(trimmed);
    return guessHostKind(host) === 'ipv6' ? `[${host}]` : host;
}

/**
 * FQDN hosts need both `<scheme>://<host>/*` (path-style) and `<scheme>://*.<host>/*`
 * (virtual-host). IP hosts are path-style only.
 */
function hostMatchPatterns(endpoint: string): string[] {
    const { protocol: maybeProto, host } = extractUrlParts(endpoint);
    const scheme: Protocol = isAllowedProtocol(maybeProto) ? maybeProto! : 'https';
    const kind = guessHostKind(host);
    const hostForPattern = kind === 'ipv6' ? `[${host}]` : host;
    const base = `${scheme}://${hostForPattern}/*`;
    if (kind === 'fqdn') {
        return [base, `${scheme}://*.${hostForPattern}/*`];
    }
    return [base];
}

/**
 * The origins one connection holds that COULD be given back, whatever its connector.
 *
 * Not "the origins it needs" — a cloud connection needs the Stream Vessel backend, and
 * this answers nothing for one. That grant is a REQUIRED permission rather than an
 * optional one: Chrome cannot revoke it, and wanting to would mean signing the user out
 * of their own account. `grantTarget` is the function that answers what a connection
 * needs, and it deliberately does not delegate here.
 *
 * connectionToOrigins alone is not enough, because it reads `serviceEndpoint` — which
 * only an S3 record has. Handed a WebDAV record it finds nothing there and answers with
 * AWS's own pattern, which is both wrong and the widest grant the extension can hold.
 * Anything reasoning about grants across a mixed connection list comes through here.
 */
export function originsOf(connection: Connection): string[] {
    if (!connection || connection.type === ConnectionTypeEnum.cloud) {
        return [];
    }
    if (isWebDavConnection(connection)) {
        return webDavOrigins(connection.baseUrl);
    }
    if (isAzureBlobConnection(connection)) {
        return azureOrigins(connection.endpoint);
    }
    // Everything else that is not S3 — drive and github today — reaches fixed hosts
    // declared in the manifest, so there is no per-connection grant to give back. The
    // guard rather than a list of connector names, so a connector added later defaults
    // to giving nothing back instead of falling through to the AWS pattern above.
    if (!isS3Connection(connection)) {
        return [];
    }
    return connectionToOrigins(connection);
}

/**
 * The origins a deleted connection was the last user of.
 *
 * Both failure modes are live. Revoking everything the deleted connection used breaks a
 * sibling pointed at the same server, and one host commonly carries two connections — a
 * personal Nextcloud folder and a shared one. Revoking nothing is the defect this fixes:
 * a server the user disconnected stays granted for good, and the list only grows.
 *
 * `remaining` is matched by id, so passing a list that still contains the deleted
 * connection is safe — the caller does not have to care whether its refresh has landed.
 */
export function revocableOrigins(deleted: Connection, remaining: Connection[]): string[] {
    // By id, so a caller may pass the list as it stands without caring whether its
    // refresh has landed yet.
    return unusedOrigins(originsOf(deleted),
        (remaining ?? []).filter(c => c?.connectionId !== deleted?.connectionId));
}

/**
 * What an EDIT stopped needing: the origins the connection held before, that nothing
 * needs now — the edited connection itself included.
 *
 * Deliberately NOT filtering by id, which is the whole difference from a deletion. The
 * edited connection is a survivor under its new address, so an edit that changed only
 * the display name frees nothing, while one that repoints the connection at another
 * server frees the old one. Filtering by id here would revoke the host a renamed
 * connection is still pointed at.
 *
 * It exists because `test()` grants the NEW host before any save and nothing gave the
 * old one back, which is the "granted list only grows" defect this module fixes, left
 * open on the one path that changes a host.
 */
export function originsFreedByEdit(before: Connection, connections: Connection[]): string[] {
    return originsUnclaimed(originsOf(before), connections);
}

/** Of `granted`, the origins no connection in `connections` lives under. */
export function originsUnclaimed(granted: string[], connections: Connection[]): string[] {
    return unusedOrigins(granted, connections ?? []);
}

/**
 * The candidates no surviving connection is living under.
 *
 * Not a set difference, because Chrome does not grant by string. `permissions.contains`
 * answers by pattern CONTAINMENT — a granted `https://*.example.com/*` makes
 * `contains(['https://cloud.example.com/*'])` true — so PackagedOriginAccessService
 * short-circuits and a connection covered by a broader grant never acquires one of its
 * own. `permissions.remove`, by contrast, subtracts exactly the patterns handed to it.
 * Comparing strings therefore hands back a wildcard a survivor is living under, and that
 * survivor silently loses host access because somebody deleted an unrelated connection.
 */
function unusedOrigins(candidates: string[], keeping: Connection[]): string[] {
    const stillNeeded = keeping.flatMap(originsOf);
    return candidates.filter(candidate =>
        !stillNeeded.some(needed => candidate === needed || covers(candidate, needed)));
}

/** `scheme://host/*`, where host may lead with `*.`. Anything else is not ours to read. */
function splitPattern(pattern: string): { scheme: string, host: string } | null {
    const match = /^([a-z*]+):\/\/([^/]+)\/\*$/i.exec(pattern ?? '');
    return match ? { scheme: match[1].toLowerCase(), host: match[2].toLowerCase() } : null;
}

/**
 * Whether granting `candidate` already covers `needed`, the way Chrome reads it.
 *
 * Host-suffix only: `https://*.example.com/*` covers `https://cloud.example.com/*` and
 * `https://example.com/*`, but nothing covers a different scheme, and `example.com` does
 * not cover `notexample.com` — the dot is required, or every lookalike domain would read
 * as covered and a real grant would be kept forever.
 */
function covers(candidate: string, needed: string): boolean {
    const a = splitPattern(candidate);
    const b = splitPattern(needed);
    if (!a || !b) return false;
    if (a.scheme !== b.scheme && a.scheme !== '*') return false;
    if (!a.host.startsWith('*.')) return a.host === b.host;
    const domain = a.host.slice(2);
    return b.host === domain || b.host.endsWith('.' + domain);
}
