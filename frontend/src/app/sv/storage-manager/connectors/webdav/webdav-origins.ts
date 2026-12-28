import { normaliseBaseUrl } from './webdav-connection.service';

/**
 * The host grant a WebDAV connection needs, derived from its address alone.
 *
 * A pure function rather than a method on the client service because two callers need it
 * from opposite sides: the client, to check the grant before every operation, and the
 * bucket selector, to offer the inline "Allow access" affordance when that check says no.
 * The selector must not have to construct a client — and therefore read the user's
 * password — merely to ask what origin to request.
 */

/**
 * Scheme and host. No port — match patterns match any port — and no virtual-host `*.host`
 * variant, which is an S3 concept and would ask for access to every subdomain of the
 * user's server for nothing.
 */
export function webDavOrigins(baseUrl: string): string[] {
    const host = webDavHost(baseUrl);
    if (!host) {
        return [];
    }
    const { protocol } = new URL(normaliseBaseUrl(baseUrl));
    return [`${protocol}//${host}/*`];
}

/** The host on its own, which is how the grant prompt names what it is asking for. */
export function webDavHost(baseUrl: string): string {
    try {
        return new URL(normaliseBaseUrl(baseUrl)).hostname;
    } catch {
        return '';
    }
}

export function webDavGrantReason(baseUrl: string): string {
    return `Stream Vessel needs permission to reach ${webDavHost(baseUrl)} to read this connection.`;
}
