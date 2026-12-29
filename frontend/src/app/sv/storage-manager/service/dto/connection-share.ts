import { normalizeBucketPath, parseBucketPath } from '@stream-vessel/s3-endpoint-kit';
import type { ConnectorId } from '../../connectors/connector-id';
import { toDate } from '../../common/compact-date';
import { HistoryAccess } from '../../common/history-access';

/**
 * Mirrors the server's SharePermission. Not a line: Upload only adds files but cannot list or open them,
 * so it is neither above nor below Read only. Compare levels through access-level.ts.
 */
export type AccessLevel = 'READ' | 'WRITE_ONLY' | 'WRITE' | 'FULL';

/** Whether we have told this person about this connection. Says nothing about their account. */
export type NotifyStatus = 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';

/** The `key_prefix` column's width, checked against the value once a trailing slash is added. */
export const MAX_KEY_PREFIX_LENGTH = 1024;

/** One scope of a connection shared with the caller. Empty `bucket` means every bucket. */
export interface SharedScope {
    shareId: string;
    bucket: string;
    keyPrefix: string;
    permission: AccessLevel;
    /** Old versions and deleted files this scope reaches. Absent on older servers. */
    history?: HistoryAccess;
    /** Added by the recipient from a public link; it ends with that link. Absent on older servers. */
    viaPublicLink?: boolean;
}

/** A grant as its owner sees it. Mirrors the server's ConnectionShareDto. */
export interface ConnectionShare {
    shareId: string;
    connectionId: string;
    recipientEmail: string;
    bucket: string;
    keyPrefix: string;
    permission: AccessLevel;
    /** Old versions and deleted files the recipient reaches. Absent on older servers. */
    history?: HistoryAccess;
    createdAt: string;
    /** When we first emailed this person about this connection; never re-stamped on a resend. */
    notifiedAt: string | null;
    notifyStatus: NotifyStatus;
    /** When this person first accepted; never cleared, so it is not "currently has access". */
    acceptedAt: string | null;
    /** Set when the recipient made this share by adding the owner's public link. */
    publicLinkId?: string | null;
    /** Set while today's resends are used up: when they come back. Null once accepted. */
    invitationResendAvailableAt?: string | null;
    /** On a grant's own answer only: this grant was due the invitation email and the limit held it back. */
    invitationEmailWithheld?: boolean;
    /** Upload only: when the newest file the person sent arrived, null before any. Absent on older servers. */
    lastUploadAt?: string | null;
}

/** One file an Upload only person sent. Mirrors the server's ShareUploadsDto.UploadedFile. */
export interface UploadedFile {
    bucket: string;
    key: string;
    /** Null when the storage reported no size. */
    size: number | null;
    uploadedAt: string;
}

/** What an Upload only person sent through one share, newest first, as its owner reads it. */
export interface ShareUploads {
    lastUploadAt: string | null;
    files: UploadedFile[];
}

/** The backend's errorCode for a Resend refused by the daily email limit. */
export const INVITATION_RESENDS_USED_UP_TODAY = 'InvitationResendsUsedUpToday';

/**
 * A Resend refused by the daily email limit, which the reloaded row explains. Any other 429 (a
 * proxy, another limiter) is still a failure the owner should see.
 */
export function isInvitationResendLimit(err: { status?: number; error?: { errorCode?: string } }): boolean {
    return err?.status === 429 && err.error?.errorCode === INVITATION_RESENDS_USED_UP_TODAY;
}

type InvitationEmailLimitFields = Pick<ConnectionShare, 'invitationResendAvailableAt'>;

/** Whether today's resends are used up: a page left open past the lift time stops showing it. */
export function invitationEmailLimited(share: InvitationEmailLimitFields, now?: Date): boolean {
    const liftsAt = toDate(share.invitationResendAvailableAt);
    return !!liftsAt && liftsAt > (now ?? new Date());
}

/** What the owner is told while today's resends are used up, or null when they are not. */
export function invitationEmailLimitNote(share: InvitationEmailLimitFields, formatTime: (iso: string) => string,
                                         now?: Date): string | null {
    if (!invitationEmailLimited(share, now)) return null;
    return `Email limit for today reached. You can resend after ${formatTime(share.invitationResendAvailableAt!)}.`;
}

/** A grant waiting on the recipient's decision. Mirrors the server's pending-invitation row. */
export interface PendingInvitation {
    connectionId: string;
    /** Absent from an older backend, where only S3 was shared. */
    connector?: ConnectorId;
    ownerEmail: string;
    connectionName: string;
    scopes: SharedScope[];
}

export interface ShareRequest {
    connectionId: string;
    recipientEmail: string;
    bucket?: string;
    keyPrefix?: string;
    permission: AccessLevel;
    /** Left out for an older server, and then a new share gets none and a re-grant keeps its own. */
    history?: HistoryAccess;
}

/**
 * `bucket` is omitted rather than sent blank: the backend reads an empty-but-present bucket as a
 * 400 on purpose, because treating it as "share everything" would be a silent over-grant.
 */
export function buildShareRequest(connectionId: string, recipientEmail: string,
                                  path: string, permission: AccessLevel, history?: HistoryAccess): ShareRequest {
    const request: ShareRequest = { connectionId, recipientEmail: recipientEmail.trim(), permission };
    if (history !== undefined) {
        request.history = history;
    }
    const { bucket, prefix } = parseBucketPath(path);
    if (bucket) {
        request.bucket = bucket;
        if (prefix) {
            request.keyPrefix = prefix;
        }
    }
    return request;
}

/** The length the backend will actually store, trailing slash included. */
export function normalizedPrefixLength(path: string): number {
    const { prefix } = parseBucketPath(path);
    if (!prefix) return 0;
    return prefix.endsWith('/') ? prefix.length : prefix.length + 1;
}

/**
 * The one canonical form of a scope, for comparing a typed path against a stored grant. Named as
 * the pair of `scopeKeyOf` rather than called through as `normalizeBucketPath`, because the two
 * halves of that comparison have to stay spelled the same way to stay comparable.
 * Built on normalizeBucketPath rather than appending a slash by hand: `media/` is a bucket with
 * an EMPTY prefix, and inventing one would miss the grant the server would actually overwrite.
 */
export function scopeKey(path: string): string {
    return normalizeBucketPath(path);
}

/** The same key for a grant as the server stores it. `keyPrefix` is optional because a mock can
 *  leave it off, and `${undefined}` would key the grant under a scope nothing can match. */
export function scopeKeyOf(share: { bucket: string; keyPrefix?: string }): string {
    return normalizeBucketPath(share.bucket ? `${share.bucket}/${share.keyPrefix ?? ''}` : '');
}

/** A revoke that 404s already achieved what it asked for: the grant is gone. */
export function revokeSucceeded(err: { status?: number }): boolean {
    return err?.status === 404;
}
