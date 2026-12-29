/** The old file tier. The server still answers it beside the permissions, and accepts it as a preset. */
export type McpScope = 'READ' | 'WRITE' | 'FULL';

/**
 * One of a key's file permissions; none includes another. Mirrors the server's FilePermission. The
 * last two reach a file's history, and a server from before them never sends them.
 */
export type FilePermission = 'LIST' | 'OPEN' | 'WRITE' | 'REPLACE_AND_DELETE' | 'HISTORY' | 'PURGE_HISTORY';

/**
 * Mirrors the server's McpTokenScopeDto: one place a token may operate. A missing `bucket` is every
 * bucket the connection reaches and a missing `keyPrefix` the whole bucket; a prefix without a
 * bucket is refused by the server.
 */
export interface McpTokenScope {
    /** The scope row's id, for removing it. Absent from a backend older than adding places. */
    id?: string;
    connectionId: string;
    bucket?: string | null;
    keyPrefix?: string | null;
}

/**
 * A token the user minted and pasted into a client, or a connection an AI client made through
 * OAuth. The user never holds a secret for the second: its access tokens live in the client.
 */
export type McpTokenKind = 'PERSONAL' | 'OAUTH';

/** What a token may do with automations, separate from its file access. */
export type McpAutomationPermission = 'NONE' | 'VIEW' | 'MANAGE';

/** AGENT tokens are listed on MCP access; AUTOMATION (app) tokens under App access on Automations. */
export type McpTokenPurpose = 'AGENT' | 'AUTOMATION';

/** Mirrors the server's McpTokenDto. Carries no secret — `tokenPrefix` is the stored 14-char fragment. */
export interface McpToken {
    id: string;
    /** For an OAUTH row, the client's self-declared name, e.g. "Claude". */
    name: string;
    /** Null on an OAUTH row, which has no token of its own to recognise. */
    tokenPrefix: string | null;
    /** Optional: a backend older than OAuth omits it, and every row it lists is PERSONAL. */
    kind?: McpTokenKind;
    /** The nearest old tier at or below the permissions; null when none fits, as for write-only. */
    scope: McpScope | null;
    /** Absent from a backend older than the file permissions: read `scope` then. */
    filePermissions?: FilePermission[];
    createdAt: string;
    lastUsedAt: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
    /** Empty means every connection on the account. Optional: a backend older than scoping omits it. */
    scopes?: McpTokenScope[];
    /** Absent (older backend) means NONE. */
    automations?: McpAutomationPermission;
    /** Absent (older backend) means AGENT. */
    purpose?: McpTokenPurpose;
}

export function isOAuthConnection(token: McpToken): boolean {
    return token.kind === 'OAUTH';
}

export function isAppToken(token: McpToken): boolean {
    return token.purpose === 'AUTOMATION';
}

export function managesAutomations(token: McpToken): boolean {
    return token.automations === 'MANAGE';
}
