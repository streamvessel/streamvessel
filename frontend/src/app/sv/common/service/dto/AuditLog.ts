import { McpTokenKind } from './McpToken';

/** How a call ended. Mirrors the server's AuditOutcome. */
export type AuditOutcome = 'OK' | 'ERROR' | 'REFUSED';

/** One row of the activity log. Mirrors the server's AuditLogEntryDto. */
export interface AuditLogEntry {
    id: string;
    createdAt: string;
    /** The MCP tool, or a web action such as `trusted_redirect_uri_added`. */
    action: string;
    outcome: AuditOutcome;
    durationMs: number;
    /** All null, and `tokenRevoked` false, for a row no token wrote. */
    tokenId: string | null;
    tokenName: string | null;
    tokenKind: McpTokenKind | null;
    tokenRevoked: boolean;
    connectionId: string | null;
    /** Null when the connection was deleted or is no longer shared with the reader. */
    connectionName: string | null;
    bucket: string | null;
    objectKey: string | null;
    /** Where a copy or move went, an automation, or a URL. Text, never a path to parse. */
    target: string | null;
}

/** Mirrors the server's AuditLogPage. `nextCursor` is null on the last page. */
export interface AuditLogPage {
    items: AuditLogEntry[];
    nextCursor: string | null;
}

/** The query every read of the log shares: the page, the actions and the CSV download. */
export interface AuditLogQuery {
    /** ISO instants; `to` absent means up to now. */
    from: string;
    to?: string;
    actions: string[];
    outcomes: AuditOutcome[];
    /** `none` selects the rows no token wrote. */
    tokenIds: string[];
    connectionIds: string[];
    bucket?: string;
    search?: string;
}

/** The CSV download, and whether the server's row cap cut it short. */
export interface AuditLogExport {
    blob: Blob;
    truncated: boolean;
}
