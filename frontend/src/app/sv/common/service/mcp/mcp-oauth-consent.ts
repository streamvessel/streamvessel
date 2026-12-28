import { FilePermission, McpAutomationPermission, McpTokenScope } from '../dto/McpToken';
import { backendBase } from '../../../../service/backend-url';
import { OAUTH_AUTOMATIONS, OAUTH_FILE_SCOPE, sortedPermissions } from './mcp-file-permissions';

/**
 * The server's authorize endpoint: where the consent form posts, and the only place the sign-in hand-off
 * may send the browser. The server sends a signed-out user to
 * `/mcp/connect?continue=<path and query of the authorize request>`; following anything else would
 * make the page an open redirect. Relative on web, the only target that reaches the page.
 */
export function authorizeEndpoint(): string {
    return backendBase() + '/oauth/authorize';
}

/**
 * `value` as the router hands it over, decoded once — the same string the page then navigates to,
 * so what is checked is what is followed. Decoding it again here would check a different string.
 * A plain prefix test is enough because the prefix ends at the `?`: whatever follows is query, and
 * nothing in a query can move the path, the host or the scheme.
 */
export function safeContinue(value: string | null | undefined): string | null {
    return typeof value === 'string' && value.startsWith(authorizeEndpoint() + '?') ? value : null;
}

export interface ConsentDecision {
    clientId: string;
    /** The framework's consent state, single-use: it, not a CSRF token, binds the POST to this flow. */
    state: string;
    /**
     * The file permissions kept, each sent as its own `files:` scope. Null or empty is a denial: the
     * authorization server reads a consent with no scope as one.
     */
    filePermissions: FilePermission[] | null;
    /** Read only alongside permissions; a denial has nothing to expire. */
    expiresInDays?: number;
    /** Read only alongside permissions. Empty or absent is every connection on the account. */
    connectionScopes?: McpTokenScope[];
    /** Read only alongside permissions. Absent or NONE sends nothing, which the server reads as none. */
    automations?: McpAutomationPermission;
}

/**
 * The form fields of the consent POST, in order: one `scope` per permission kept. A denial carries
 * no `scope`, no expiry, no places and no automations permission. Places go as one JSON field in
 * the token API's `scopes` shape, which the server checks with the same rules; none is sent for the
 * whole account, as the token dialog sends no `scopes`.
 */
export function consentFields(decision: ConsentDecision): [string, string][] {
    const fields: [string, string][] = [['client_id', decision.clientId], ['state', decision.state]];
    if (decision.filePermissions?.length) {
        for (const permission of sortedPermissions(decision.filePermissions)) {
            fields.push(['scope', OAUTH_FILE_SCOPE[permission]]);
        }
        fields.push(['expires_in_days', String(decision.expiresInDays)]);
        if (decision.connectionScopes?.length) {
            fields.push(['connection_scopes', JSON.stringify(decision.connectionScopes)]);
        }
        if (decision.automations && decision.automations !== 'NONE') {
            fields.push(['automations', OAUTH_AUTOMATIONS[decision.automations]]);
        }
    }
    return fields;
}

/**
 * The host of an address the user could trust, as the server accepts it: https, no user name, no
 * #fragment, and a host the browser and the server read alike (no percent escape, no underscore, which
 * the server refuses). Null otherwise. The server checks again; this only spares a round trip.
 */
export function trustableHost(value: string): string | null {
    const trimmed = value.trim();
    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return null;
    }
    // Read from the raw string: URL decodes %2e in the host, so url.hostname never shows the escape.
    const authority = trimmed.replace(/^https:\/\//i, '').split(/[/?#]/, 1)[0];
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || trimmed.includes('#')
        || authority.includes('%') || url.hostname.includes('_')) {
        return null;
    }
    return url.hostname;
}
