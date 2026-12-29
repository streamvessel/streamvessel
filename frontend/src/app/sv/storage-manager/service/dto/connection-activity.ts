import type { HistoryAccess } from '../../common/history-access';

/** What was done to a connection's files or settings, as the server's `GET /api/s3/activity` records it. */
export type ConnectionActivityAction =
    | 'RESTORE'
    | 'UNDELETE'
    | 'PURGE'
    | 'VERSIONING_TURNED_ON'
    | 'VERSIONING_SUSPENDED'
    | 'SHARE_HISTORY_CHANGED';

/** ATTEMPTED: the request went out and its answer never came back, so the outcome is not known. */
export type ConnectionActivityOutcome = 'ATTEMPTED' | 'COMPLETED' | 'FAILED';

/** One entry. Fields the server has no value for are left out. */
export interface ConnectionActivityEntry {
    id: number;
    /** ISO instant. */
    at: string;
    action: ConnectionActivityAction;
    outcome: ConnectionActivityOutcome;
    actorKind: 'OWNER' | 'RECIPIENT';
    /** Both absent when the account is gone. */
    actorName?: string;
    actorEmail?: string;
    /** MCP: an AI app did it, with the key `tokenName` names. */
    channel: 'WEB' | 'MCP';
    tokenName?: string;
    bucket?: string;
    /** The file; for SHARE_HISTORY_CHANGED, the share's folder prefix. */
    key?: string;
    versionId?: string;
    /** ISO instant the version was written, kept when the row was; absent for a delete marker. */
    versionLastModified?: string;
    /** SHARE_HISTORY_CHANGED: whose share. */
    recipientEmail?: string;
    /** SHARE_HISTORY_CHANGED: the share's new access to old versions. */
    history?: HistoryAccess;
}

/** One page, newest first. `nextBefore` goes back as `before` for the next page; null on the last. */
export interface ConnectionActivityPage {
    entries: ConnectionActivityEntry[];
    nextBefore: number | null;
}
