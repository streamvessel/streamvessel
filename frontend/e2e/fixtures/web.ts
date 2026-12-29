import { test as base, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { openExplorerView } from '../helpers/explorer';
import { sel } from '../helpers/selectors';
import { installAssistantRoutes, MockAssistant } from './assistant-mock';

/**
 * In-memory backend mock for web e2e specs. Pre-seed state via the public
 * helpers; the route handlers (installed by the `mockBackend` fixture) read
 * from the same instance, so a POST during a test updates state that
 * subsequent GETs see.
 *
 * Endpoints covered (matched as substrings on the URL):
 *   GET  /be/csrf                                        → {}, sets the XSRF-TOKEN cookie
 *   GET  /be/auth                                        → { status: mock.loggedIn, consoleFingerprint? }
 *   GET  /be/api/install/config                          → mock.installConfig | mock.installConfigStatus (404)
 *   GET  /be/auth/token                                  → { token: 'mock' }
 *   POST /be/auth/otp/request                            → 202 (400 if not an address, 403 without X-XSRF-TOKEN)
 *   POST /be/auth/otp/verify                             → 200 | 401 (see mock.validCode; 403 without X-XSRF-TOKEN)
 *   POST /be/auth/otp/verify-link                        → 200 | 401 (see mock.validLinkToken; 403 without X-XSRF-TOKEN)
 *   POST /be/auth/token/otp/request                      → 202 (CSRF-exempt; what a packaged client calls)
 *   POST /be/auth/token/otp                              → { token, expiresAt, user } | 401 (see mock.validCode)
 *   GET  /be/api/users/me                                → { id, email, names, … } (see mock.registered)
 *   POST /be/api/users/me                                → {} (accepting the terms sets mock.registered)
 *   GET  /be/api/users/me/registration                   → { status: mock.registered }
 *   GET  /be/api/s3/connections                          → S3Connection[] (owned only)
 *   GET  /be/api/s3/connections?include=shared           → S3Connection[] (owned + sharedConnections)
 *   POST /be/api/s3/connections                          → {connection, corsOutcomes} (create seeds)
 *   POST /be/api/s3/connections?checkConnection=true     → TestConnectionResult (unscoped, testBuckets w/ CORS fields)
 *   GET  /be/api/s3/connections/{id}                     → S3Connection (single; owned or shared)
 *   PUT  /be/api/s3/connections/{id}                     → CorsOutcome[] (update)
 *   DELETE /be/api/s3/connections/{id}                   → 204 | 404
 *   POST /be/api/s3/connections/{id}/cors                → CorsOutcome[] (Apply CORS)
 *   GET|POST /be/api/s3/connections/{id}/cors?bucket=    → CorsOutcome (one bucket: none for this app / added)
 *   GET  /be/api/s3/connections/{id}/buckets             → string[]
 *   POST /be/api/s3/connections/{id}/buckets             → {name, region, cors} (appends to the list; see mock.bucketCreateRefusal)
 *   /be/api/assistant/** and /be/api/s3/connections/{id}/versioning → assistant-mock.ts (mock.assistant)
 *   GET  /be/api/s3/shares[?connectionId={id}]           → ConnectionShare[]
 *   POST /be/api/s3/shares                               → ConnectionShare (created, appended to mock.shares)
 *   PUT  /be/api/s3/shares/{shareId}                     → ConnectionShare (permission and history change)
 *   DELETE /be/api/s3/shares/{shareId}                   → 204 | 404
 *   GET  /be/api/s3/shares/received/pending              → PendingInvitation[] (mock.pendingInvitations)
 *   POST /be/api/s3/shares/received/{connectionId}/accept → 204 | 404 (moves the invitation into sharedConnections)
 *   DELETE /be/api/s3/shares/received/{connectionId}     → 204 | 404 (decline a pending invitation, or leave an accepted one)
 *   GET  /be/api/s3/list/page?mode=children|folders      → {items, nextContinuationToken} (one folder level, 1000 per page)
 *   GET  /be/api/s3/list/page?mode=all                   → {items, nextContinuationToken} (recursive, 1000 per page; backs bucket search)
 *   GET  /be/api/s3/object/content                       → the object's bytes (seedObjectContent) | 404
 *   GET  /be/api/s3/object/versions?key=                 → one page of a file's history (seedVersions), all of it
 *   GET  /be/api/s3/object/versions/content|metadata     → one version's bytes | its metadata (seedVersions) | 404
 *   GET  /be/api/s3/object/versions/link                 → 404: the read-only views read through the backend
 *   POST /be/api/s3/object/versions/restore              → copies the version on top as the current one (versionRestores)
 *   GET  /be/api/s3/object/multipart/uploads             → UnfinishedUpload[] (404 if !mock.maintenanceEndpoints)
 *   GET  /be/api/s3/object/multipart/uploads/parts       → UnfinishedUploadParts (404 if !mock.maintenanceEndpoints)
 *   DELETE /be/api/s3/object/multipart                   → 204 (abort; appended to mock.abortedUploads)
 *   GET  /be/api/s3/object/bucket/exposure                → BucketExposure (404 if !mock.maintenanceEndpoints)
 *   GET  /be/api/s3/object/bucket/size                   → BucketSizeChunk (404 if !mock.maintenanceEndpoints)
 *   GET  /be/api/s3/object/bucket/metrics                → BucketMetrics   (404 if !mock.maintenanceEndpoints)
 *   GET  /be/api/s3/activity?connectionId=&before=&limit= → {entries, nextBefore} from seedActivity, newest first;
 *                                                          404 for a connection the caller does not own, or if !mock.activityEndpoints
 *   GET  /be/api/mcp/tokens                              → McpToken[]
 *   POST /be/api/mcp/tokens                              → CreatedMcpToken (fixed plaintext)
 *   GET  /be/api/mcp/tokens/on-my-connections            → mock.mcpTokensOnMyConnections
 *   DELETE /be/api/mcp/tokens/{id}                       → 204 (revoked: sets revokedAt)
 *   POST /be/api/mcp/tokens/{id}/scopes                  → McpToken (the place added)
 *   DELETE /be/api/mcp/tokens/{id}/scopes/{scopeId}      → McpToken (the place removed)
 *   GET  /be/api/public-links[?connectionId={id}]        → mock.publicLinks (the owner's list the Share dialog counts)
 *   GET|PUT|DELETE /be/api/mcp/suggested-place           → mock.suggestedPlace (PUT sets it, DELETE clears it)
 *   GET  /be/api/mcp/oauth/clients?clientId=&state=      → mock.mcpOAuthClient (the app a consent screen names)
 *   GET  /be/api/mcp/settings                            → { auditLogEnabled: mock.auditLogEnabled }
 *   GET  /be/api/mcp/audit-log                           → AuditLogPage from mock.auditLog (newest first; honours
 *                                                          size, cursor, outcome, action, tokenId, q; 404 if !mock.auditLogEndpoints)
 *   GET  /be/api/mcp/audit-log/actions                   → the distinct actions in mock.auditLog, sorted
 *   GET  /be/api/mcp/audit-log/export                    → a CSV of the filtered rows (appended to mock.auditLogExports)
 *
 * Zoom (seedZoomMeeting; a Zoom connection is seeded with seedConnection and connector 'zoom'):
 *   GET  /be/api/zoom/availability                       → mock.zoomAvailability
 *   GET  /be/api/zoom/{cid}/users                        → { users: [{ id: 'me', … }] }
 *   GET  /be/api/zoom/{cid}/years                        → { years } (from the seeded meetings, newest first)
 *   GET  /be/api/zoom/{cid}/months?year=&trash=          → { months: [{ month, count }] } (non-empty only)
 *   GET  /be/api/zoom/{cid}/meetings?year=&month=&trash= → { meetings } (one page, files on that side only)
 *   GET  /be/api/zoom/{cid}/meeting?meeting=             → Meeting | 404 (the recordings side, as Zoom answers it)
 *   GET  /be/api/zoom/{cid}/file/link?meeting=&file=     → { url } (a data: URL)
 *   GET  /be/api/zoom/{cid}/file/content?meeting=&file=  → the file's seeded text
 *   DELETE /be/api/zoom/{cid}/file?meeting=&file=        → 204 (the file moves to the trash; appended to mock.zoomTrashed)
 *   DELETE /be/api/zoom/{cid}/meeting?meeting=           → 204 (every file moves to the trash)
 *   POST /be/api/zoom/{cid}/restore?meeting=[&file=]     → 204 (back out of the trash)
 *   GET  /be/api/zoom/{cid}/archive                      → 404 (no rule)
 *
 * Webex (seedWebexRecording; connector 'webex') answers the same routes under /be/api/webex from
 * mock.webexMeetings / webexAvailability / webexTrashed, as the server's WebexController does: a month's
 * listing names the video alone (GET /meeting has every file), and DELETE /file is a 400, since
 * Webex moves whole recordings to its recycle bin.
 */

export type MockS3Connection = {
    connectionId?: string;
    connectionName: string;
    accessKey?: string;
    secretKey?: string;
    serviceEndpoint?: string;
    pathStyle?: boolean;
    region?: string;
    type?: 'cloud' | 'local';
    [key: string]: unknown;
};

export type MockS3Object = {
    bucket: string;
    key: string;
    size: number;
    lastModified: string;
    /** What the caller may do at this key. Omit for an unrestricted row. */
    permission?: 'READ' | 'WRITE_ONLY' | 'WRITE' | 'FULL' | null;
    /** What a share's recipient may do with this key's history. Omit for an owner's row. */
    history?: MockShareHistory;
};

// Bucket shape in the connection-test response. Mirrors the app's S3Bucket
// CORS fields without importing across the e2e/src boundary.
export type MockTestBucket = {
    name: string;
    creationDate: string;
    cors: boolean;
    corsStatus: 'CONFIGURED' | 'NOT_CONFIGURED' | 'NOT_SUPPORTED' | 'FAILED' | 'SKIPPED';
    corsError: string | null;
};

export type MockCorsOutcome = { bucket: string; status: string; error: string | null };

// Mirrors the app's ConnectionShare DTO without importing across the e2e/src boundary.
// `bucket` is optional on purpose: the app omits it for a whole-connection share.
export type MockConnectionShare = {
    shareId: string;
    connectionId: string;
    recipientEmail: string;
    bucket?: string;
    keyPrefix?: string;
    permission: 'READ' | 'WRITE_ONLY' | 'WRITE' | 'FULL';
    createdAt: string;
    notifiedAt: string | null;
    notifyStatus: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
    /** When this person first accepted; never cleared. Mirrors the app's ConnectionShare. */
    acceptedAt: string | null;
    /** Old versions and deleted files the recipient reaches. Served as NONE when a spec leaves it out. */
    history?: MockShareHistory;
};

export type MockShareHistory = 'NONE' | 'SEE' | 'PURGE';

/** the server's clamp: Upload only holds none, Read only and Read and write at most SEE, Full anything. */
function clampMockHistory(permission: MockConnectionShare['permission'], history: MockShareHistory | undefined): MockShareHistory {
    const wanted = history ?? 'NONE';
    if (permission === 'WRITE_ONLY') return 'NONE';
    if (permission !== 'FULL' && wanted === 'PURGE') return 'SEE';
    return wanted;
}

/** Asking for history the level cannot hold is the server's 400. */
function holdsMockHistory(permission: MockConnectionShare['permission'], history: MockShareHistory | undefined): boolean {
    return history === undefined || clampMockHistory(permission, history) === history;
}

function withHistory(share: MockConnectionShare): MockConnectionShare {
    return { ...share, history: share.history ?? 'NONE' };
}

export type MockInvitationScope = { shareId: string; bucket: string; keyPrefix: string; permission: 'READ' | 'WRITE_ONLY' | 'WRITE' | 'FULL' };

// Mirrors the app's PendingInvitation DTO without importing across the e2e/src boundary.
export type MockPendingInvitation = {
    connectionId: string;
    ownerEmail: string;
    connectionName: string;
    scopes: MockInvitationScope[];
};

export type MockUnfinishedUpload = {
    bucket: string;
    key: string;
    uploadId: string;
    initiated: string;
    /** What GET /object/multipart/uploads/parts answers for this upload. */
    parts?: { partCount: number; bytes: number; lastPartAt?: string };
};

// Mirrors the app's BucketExposure DTO (service/dto/bucket-exposure.ts) without importing
// across the e2e/src boundary. `listing`/`objects` are typed as `string` rather than the
// app's ExposureVerdict union: this file has no reason to import that type just to re-narrow
// it, and a spec seeding an invalid value is a spec bug the app's own `sanitizeExposure`
// would fold to 'unknown' anyway.
export type MockBucketExposure = {
    bucket: string;
    listing: string;
    objects: string;
    listingReason?: string;
    objectsReason?: string;
    probedKey?: string;
    checkedAt: string;
};

// Mirrors the app's BucketSizeChunk / BucketMetrics DTOs (service/dto/bucket-size.ts) without
// importing across the e2e/src boundary. Both are flat and primitive-only, so there is no union
// to re-narrow the way MockBucketExposure re-narrows ExposureVerdict.
export type BucketSizeChunk = {
    bucket: string;
    bytes: number;
    objects: number;
    nextToken?: string;
    restarted?: boolean;
};

export type BucketMetrics = {
    bucket: string;
    bytes: number;
    objects: number;
    reportedAt: string;
};

// Mirrors the app's McpToken DTO without importing across the e2e/src boundary.
export type MockMcpToken = {
    id: string;
    name: string;
    tokenPrefix: string;
    scope: 'READ' | 'WRITE' | 'FULL';
    createdAt: string;
    lastUsedAt: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
    scopes?: { id?: string; connectionId: string; bucket?: string; keyPrefix?: string }[];
};

/** One recording file the Zoom mock serves. Mirrors the app's ZoomRecordingFile. */
export type MockZoomFile = {
    id: string;
    name: string;
    fileType: string;
    kind: 'VIDEO' | 'AUDIO' | 'TRANSCRIPT' | 'CHAT' | 'CAPTIONS' | 'TIMELINE' | 'OTHER';
    size: number;
    status: string;
    /** What GET /file/content answers. */
    content?: string;
    /** In Zoom's trash rather than in the recordings. */
    trashed?: boolean;
};

/** One meeting the Zoom mock serves. Mirrors the app's ZoomMeeting, files included. */
export type MockZoomMeeting = {
    uuid: string;
    id: number;
    topic: string;
    startTime: string;
    duration: number;
    folderName: string;
    totalSize: number;
    files: MockZoomFile[];
};

/** A key, or a key with its object's size. */
export type SeedEntry = string | { key: string; size: number };

const listingKey = (connectionId: string, bucket: string, path: string): string =>
    `${connectionId}|${bucket}|${path}`;

/** What accepting turns an invitation into. `bucketPath` is set only for a single scoped
 *  folder — multiple scopes collapse to a count in the UI, and a whole-connection share has none. */
function toSharedConnection(invitation: MockPendingInvitation): MockS3Connection {
    const scopes = invitation.scopes;
    const single = scopes.length === 1 ? scopes[0] : undefined;
    return {
        connectionId: invitation.connectionId,
        connectionName: invitation.connectionName,
        owned: false,
        ownerEmail: invitation.ownerEmail,
        permission: scopes[0]?.permission ?? 'READ',
        scopes,
        bucketPath: single?.bucket ? `${single.bucket}${single.keyPrefix ? '/' + single.keyPrefix : ''}` : undefined,
    };
}

export type MockAuditLogEntry = {
    id: string;
    createdAt: string;
    action: string;
    outcome: 'OK' | 'ERROR' | 'REFUSED';
    durationMs: number;
    tokenId: string | null;
    tokenName: string | null;
    tokenKind: 'PERSONAL' | 'OAUTH' | null;
    tokenRevoked: boolean;
    connectionId: string | null;
    connectionName: string | null;
    bucket: string | null;
    objectKey: string | null;
    target: string | null;
};

/** One entry of a connection's activity, as the server's `GET /api/s3/activity` answers it. */
export type MockActivityEntry = {
    id: number;
    at: string;
    action: 'RESTORE' | 'UNDELETE' | 'PURGE' | 'VERSIONING_TURNED_ON' | 'VERSIONING_SUSPENDED' | 'SHARE_HISTORY_CHANGED';
    outcome: 'ATTEMPTED' | 'COMPLETED' | 'FAILED';
    actorKind: 'OWNER' | 'RECIPIENT';
    actorName?: string;
    actorEmail?: string;
    channel: 'WEB' | 'MCP';
    tokenName?: string;
    bucket?: string;
    key?: string;
    versionId?: string;
    versionLastModified?: string;
    recipientEmail?: string;
    history?: MockShareHistory;
};

export class WebMockBackend {
    /** The assistant's routes and what they answer (`assistant-mock.ts`). */
    readonly assistant = new MockAssistant();
    readonly connections: MockS3Connection[] = [];
    /** Grants over the caller's own connections — what GET /be/api/s3/shares serves. */
    readonly shares: MockConnectionShare[] = [];
    /**
     * Connections someone else shared with the caller. Kept apart from `connections`
     * because only `?include=shared` returns them, exactly as the backend does.
     */
    readonly sharedConnections: MockS3Connection[] = [];
    /** Invitations waiting on the caller's answer — what GET /shares/received/pending serves. */
    readonly pendingInvitations: MockPendingInvitation[] = [];
    /** Buckets returned by POST /connections?checkConnection=true. */
    testBuckets: MockTestBucket[] = [
        { name: 'mock-bucket', creationDate: new Date().toISOString(), cors: true, corsStatus: 'CONFIGURED', corsError: null },
    ];
    /**
     * Drives GET /be/auth. Specs that exercise the logged-out routes (/login,
     * /login/verify) MUST set this to false before navigating — isLoggedOutGuard
     * redirects a logged-in visitor to /after-login, so they would never see the screen.
     */
    loggedIn = true;
    /** The console session's fingerprint GET /be/auth names, for a console-session install. */
    consoleFingerprint: string | null = null;
    /**
     * What GET /be/api/install/config answers: a config, or a bare status. Null acts
     * as a server without the route (404 signed in), so the build flags alone decide and other
     * specs see the app unchanged.
     */
    installConfig: Record<string, unknown> | null = null;
    installConfigStatus = 404;
    /** Whether the terms are accepted. False leaves an account behind the terms step. */
    registered = true;
    /** The only code POST /be/auth/otp/verify accepts. */
    validCode = '123456';
    /** The only token POST /be/auth/otp/verify-link accepts. */
    validLinkToken = 'valid-token';
    /** Addresses that reached POST /be/auth/otp/request, in order. */
    readonly otpRequests: string[] = [];
    /** Per-bucket outcome array returned by POST /cors and update, and carried on a create. */
    corsOutcomes: MockCorsOutcome[] = [];
    /** Seed list for GET /be/api/mcp/tokens. */
    mcpTokens: MockMcpToken[] = [{
        id: 'a1', name: 'laptop', tokenPrefix: 'svmcp_8Kj2mQxR', scope: 'READ',
        createdAt: '2026-08-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null,
    }];
    /** Seed list for GET /be/api/mcp/tokens/on-my-connections: others' keys on the user's connections. */
    mcpTokensOnMyConnections: unknown[] = [];
    /** Bodies of POST /be/api/mcp/tokens, in order. */
    readonly mcpTokenRequests: unknown[] = [];
    /** What GET /be/api/public-links answers: the owner's links, which the Share dialog counts. */
    publicLinks: unknown[] = [];
    /** What GET /be/api/mcp/suggested-place answers: the share dialog's hint to an app that signs in. */
    suggestedPlace: { connectionId: string; bucket?: string; keyPrefix?: string } | null = null;
    /** What GET /be/api/mcp/oauth/clients answers: the app a consent screen (/mcp/connect) names. */
    mcpOAuthClient = {
        clientId: 'e2e-client', name: 'Claude', redirectHosts: ['claude.ai'], loopbackOnly: false,
        redirectHost: 'claude.ai', redirectBasis: 'ALLOWLISTED',
    };
    /** What GET /be/api/mcp/settings answers. */
    auditLogEnabled = true;
    /** The activity log, newest first; seed with seedAuditLog. */
    auditLog: MockAuditLogEntry[] = [];
    /** False stands in for a backend that predates the activity log routes: all three answer 404. */
    auditLogEndpoints = true;
    /** Query strings of GET /be/api/mcp/audit-log and /export, in order. */
    readonly auditLogRequests: string[] = [];
    readonly auditLogExports: string[] = [];
    /** Each connection's activity, newest first; seed with seedActivity. */
    readonly activity = new Map<string, MockActivityEntry[]>();
    /** False stands in for a backend that predates GET /api/s3/activity: it answers 404. */
    activityEndpoints = true;
    /** Query strings of GET /be/api/s3/activity, in order. */
    readonly activityRequests: string[] = [];
    private readonly bucketsByConnection = new Map<string, string[]>();
    /** Bodies of POST /be/api/s3/connections/{id}/buckets, in order, with the connection id. */
    readonly bucketCreateRequests: { connectionId: string; body: { name: string; region?: string } }[] = [];
    /** Set to make the next creates answer as the provider refusing them. */
    bucketCreateRefusal: { status: number; s3ErrorCode: string } | null = null;
    /** The `cors` a create answers: null is a connection that does not apply CORS. */
    bucketCreateCors: MockCorsOutcome | null = null;
    private readonly listings = new Map<string, MockS3Object[]>();
    private readonly recursiveListings = new Map<string, MockS3Object[]>();
    readonly unfinishedUploads = new Map<string, MockUnfinishedUpload[]>();
    /** False stands in for a backend that predates the maintenance endpoints: both GETs answer 404. */
    maintenanceEndpoints = true;
    readonly abortedUploads: string[] = [];
    private readonly exposures = new Map<string, MockBucketExposure>();
    /** Chunks GET /object/bucket/size answers for `connectionId|bucket`, in order. Each chunk's
     *  `nextToken` is the INDEX of the chunk that follows it, so the handler is a lookup and not
     *  a call counter: a retried request answers the same chunk it answered before. */
    sizeChunks = new Map<string, BucketSizeChunk[]>();
    /** What GET /object/bucket/metrics answers for `connectionId|bucket`. */
    bucketMetrics = new Map<string, BucketMetrics>();
    /** The keys of the bucket `openSeeded` opens. */
    seededKeys: SeedEntry[] = [];
    /** A file's history, newest first, by `connectionId|bucket|key`, each version with its bytes. */
    private readonly objectVersions = new Map<string, MockObjectVersion[]>();
    /** Every POST /object/versions/restore, in order. */
    readonly versionRestores: { connectionId: string; bucket: string; key: string; versionId: string }[] = [];
    /** What GET /object/content answers, by `connectionId|bucket|key`: the text viewer's read. */
    private readonly objectContents = new Map<string, string | Buffer>();
    /** What GET /be/api/zoom/availability answers. */
    zoomAvailability = { personal: true, company: false };
    /** Meetings every Zoom connection lists, for the user `me`. */
    readonly zoomMeetings: MockZoomMeeting[] = [];
    /** Every request that moved a file to the trash or out of it, in order: `trash|restore:<uuid>:<file id|*>`. */
    readonly zoomTrashed: string[] = [];

    seedZoomMeeting(meeting: MockZoomMeeting): MockZoomMeeting {
        this.zoomMeetings.push(meeting);
        return meeting;
    }

    /** What GET /be/api/webex/availability answers. */
    webexAvailability = { personal: true, company: false };
    /** Recordings every Webex connection lists, for the user `me`: one per folder. */
    readonly webexMeetings: MockZoomMeeting[] = [];
    /** As `zoomTrashed`, for Webex: `trash|restore:<recording id>:*`. */
    readonly webexTrashed: string[] = [];

    seedWebexRecording(recording: MockZoomMeeting): MockZoomMeeting {
        this.webexMeetings.push(recording);
        return recording;
    }

    seedConnection(input: MockS3Connection): MockS3Connection {
        const created: MockS3Connection = {
            // the server always sends `owned`, true for the caller's own connection.
            owned: true,
            ...input,
            // After the spread, not before: the create payload carries an explicit
            // connectionId: null, which would otherwise clobber the generated id.
            connectionId: input.connectionId ?? randomUUID(),
        };
        this.connections.push(created);
        return created;
    }

    seedSharedConnection(input: MockS3Connection): MockS3Connection {
        const created: MockS3Connection = {
            // Before the spread: the "Shared with me" tab keys off `owned === false`,
            // so a caller that forgets it would otherwise seed an owned-looking row.
            owned: false,
            ...input,
            connectionId: input.connectionId ?? randomUUID(),
        };
        this.sharedConnections.push(created);
        return created;
    }

    setBuckets(connectionId: string, buckets: string[]): void {
        this.bucketsByConnection.set(connectionId, buckets);
    }

    getBuckets(connectionId: string): string[] {
        return this.bucketsByConnection.get(connectionId) ?? ['mock-bucket'];
    }

    seedListing(connectionId: string, bucket: string, path: string, objects: MockS3Object[]): void {
        this.listings.set(listingKey(connectionId, bucket, path), objects);
    }

    /** The bytes the text viewer reads for one object (GET /object/content); list it with seedListing. */
    seedObjectContent(connectionId: string, bucket: string, key: string, body: string | Buffer): void {
        this.objectContents.set(listingKey(connectionId, bucket, key), body);
    }

    /** A file's history (GET /object/versions), newest first; the first is current. Nothing here restores. */
    seedVersions(connectionId: string, bucket: string, key: string, versions: MockObjectVersion[]): void {
        this.objectVersions.set(listingKey(connectionId, bucket, key), versions);
    }

    getVersions(connectionId: string, bucket: string, key: string): MockObjectVersion[] {
        return this.objectVersions.get(listingKey(connectionId, bucket, key)) ?? [];
    }

    /** A restore as the server does it: the version's bytes become a new current version on top. */
    restoreVersion(connectionId: string, bucket: string, key: string, versionId: string): MockObjectVersion | undefined {
        const versions = this.getVersions(connectionId, bucket, key);
        const source = versions.find(version => version.versionId === versionId);
        if (!source) { return undefined; }
        this.versionRestores.push({ connectionId, bucket, key, versionId });
        const restored: MockObjectVersion = { versionId: `restored-${this.versionRestores.length}`, latest: true,
            lastModified: new Date().toISOString(), body: source.body };
        this.objectVersions.set(listingKey(connectionId, bucket, key),
            [restored, ...versions.map(version => ({ ...version, latest: false }))]);
        return restored;
    }

    getObjectContent(connectionId: string, bucket: string, key: string): string | Buffer | undefined {
        return this.objectContents.get(listingKey(connectionId, bucket, key));
    }

    getListing(connectionId: string, bucket: string, path: string): MockS3Object[] {
        return this.listings.get(listingKey(connectionId, bucket, path)) ?? [];
    }

    /**
     * The recursive listing behind bucket search, seeded per bucket rather than
     * per prefix: the real endpoint takes no delimiter, so one call returns the
     * whole keyspace under a prefix instead of one folder level.
     */
    seedRecursiveListing(connectionId: string, bucket: string, objects: MockS3Object[]): void {
        this.recursiveListings.set(`${connectionId}|${bucket}`, objects);
    }

    getRecursiveListing(connectionId: string, bucket: string, prefix: string): MockS3Object[] {
        const all = this.recursiveListings.get(`${connectionId}|${bucket}`) ?? [];
        return all.filter(o => o.key.startsWith(prefix));
    }

    /**
     * Seeds the listings a bucket of `keys` answers: one per folder and the recursive one
     * behind search. A key ending in '/' is only a folder. A bare key is sized like
     * MiniStack's seed body, `seed:<key>`.
     */
    seedBucketKeys(connectionId: string, bucket: string, keys: SeedEntry[]): void {
        const lastModified = new Date().toISOString();
        const levels = new Map<string, Map<string, MockS3Object>>();
        const add = (path: string, row: MockS3Object) => {
            const level = levels.get(path) ?? new Map<string, MockS3Object>();
            level.set(row.key, row);
            levels.set(path, level);
        };
        const all: MockS3Object[] = [];
        for (const entry of keys) {
            const { key, size } = typeof entry === 'string' ? { key: entry, size: `seed:${entry}`.length } : entry;
            all.push({ bucket, key, size, lastModified });
            const parts = key.split('/');
            let parent = '';
            for (const part of parts.slice(0, -1)) {
                const folder = `${parent}${part}/`;
                if (!levels.get(parent)?.has(folder)) add(parent, { bucket, key: folder, size: 0, lastModified });
                parent = folder;
            }
            if (!key.endsWith('/')) add(parent, { bucket, key, size, lastModified });
        }
        const byKey = (a: MockS3Object, b: MockS3Object) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
        for (const [path, level] of levels) this.seedListing(connectionId, bucket, path, [...level.values()].sort(byKey));
        this.seedRecursiveListing(connectionId, bucket, all.sort(byKey));
    }

    seedUnfinishedUploads(connectionId: string, bucket: string, uploads: MockUnfinishedUpload[]): void {
        this.unfinishedUploads.set(`${connectionId}|${bucket}`, uploads);
    }

    seedExposure(connectionId: string, exposure: MockBucketExposure): void {
        this.exposures.set(`${connectionId}|${exposure.bucket}`, exposure);
    }

    getExposure(connectionId: string, bucket: string): MockBucketExposure | undefined {
        return this.exposures.get(`${connectionId}|${bucket}`);
    }

    seedSizeChunks(connectionId: string, bucket: string, chunks: { bytes: number; objects: number; last?: boolean }[]): void {
        this.sizeChunks.set(`${connectionId}|${bucket}`, chunks.map((chunk, i) => ({
            bucket, bytes: chunk.bytes, objects: chunk.objects,
            nextToken: chunk.last ? undefined : String(i + 1),
        })));
    }

    seedBucketMetrics(connectionId: string, bucket: string, metrics: Omit<BucketMetrics, 'bucket'>): void {
        this.bucketMetrics.set(`${connectionId}|${bucket}`, { bucket, ...metrics });
    }

    /**
     * Seeds `count` log rows, newest first, one every `stepMinutes` back from `newest`: a mix of
     * actions, results, apps and files, deterministic so specs can assert on them.
     */
    seedAuditLog(count: number, newest = new Date(), stepMinutes = 37): MockAuditLogEntry[] {
        const actions = ['read_object', 'list_objects', 'write_object', 'delete_object', 'copy_object', 'find_objects'];
        const apps = [
            { tokenId: 'oauth-claude', tokenName: 'Claude', tokenKind: 'OAUTH' as const, tokenRevoked: false },
            { tokenId: 'a1', tokenName: 'laptop', tokenKind: 'PERSONAL' as const, tokenRevoked: false },
            { tokenId: 'old-cursor', tokenName: 'Cursor (old)', tokenKind: 'PERSONAL' as const, tokenRevoked: true },
        ];
        const files = ['reports/2026/q4-summary.pdf', 'photos/team offsite/IMG_2041.jpg', 'logs/app/2026-12-14.log.gz',
            'invoices/acme/INV-0042.pdf', 'backups/db/nightly.sql.gz', 'notes/meeting.md'];
        for (let i = 0; i < count; i++) {
            const action = actions[i % actions.length];
            const app = apps[i % 7 === 6 ? 2 : i % 3 === 0 ? 1 : 0];
            const outcome = i % 11 === 4 ? 'ERROR' : i % 17 === 9 ? 'REFUSED' : 'OK';
            this.auditLog.push({
                id: `00000000-0000-4000-8000-${String(this.auditLog.length + 1).padStart(12, '0')}`,
                createdAt: new Date(newest.getTime() - i * stepMinutes * 60_000).toISOString(),
                action, outcome, durationMs: 40 + ((i * 97) % 1900),
                ...app,
                connectionId: 'mock-conn-1', connectionName: i % 13 === 12 ? null : 'Company backups',
                bucket: 'acme-data', objectKey: action === 'list_objects' ? 'photos/' : files[i % files.length],
                target: action === 'copy_object' ? 'acme-archive/2026/' + files[i % files.length] : null,
            });
        }
        return this.auditLog;
    }

    /**
     * Seeds `count` entries of one connection's activity, newest first, one every `stepMinutes` back
     * from `newest`: every action, outcome, actor and channel, deterministic so specs can assert on them.
     */
    seedActivity(connectionId: string, count: number, newest = new Date(), stepMinutes = 53): MockActivityEntry[] {
        const files = ['reports/2026/q4-summary.pdf', 'notes/meeting.md', 'photos/team offsite/IMG_2041.jpg', 'invoices/acme/INV-0042.pdf'];
        const versions = ['3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY', 'Q2yVnIW0tUyUFqbJdQ3o2yxkN6wQhG4c', 'null'];
        const kinds: Omit<MockActivityEntry, 'id' | 'at' | 'outcome' | 'actorKind' | 'channel'>[] = [
            { action: 'RESTORE', bucket: 'acme-data', key: files[0], versionId: versions[0], versionLastModified: '2026-12-20T08:00:00Z' },
            { action: 'SHARE_HISTORY_CHANGED', bucket: 'acme-data', key: 'team/', recipientEmail: 'rita@example.com', history: 'SEE' },
            { action: 'UNDELETE', bucket: 'acme-data', key: files[1] },
            { action: 'PURGE', bucket: 'acme-data', key: files[2], versionId: versions[1], versionLastModified: '2026-11-30T16:45:12Z' },
            { action: 'VERSIONING_TURNED_ON', bucket: 'acme-data' },
            { action: 'RESTORE', bucket: 'acme-archive', key: files[3], versionId: versions[2], versionLastModified: '2026-10-02T09:15:00Z' },
            { action: 'VERSIONING_SUSPENDED', bucket: 'acme-archive' },
        ];
        const list = this.activity.get(connectionId) ?? [];
        const firstId = 1000 + count;
        for (let i = 0; i < count; i++) {
            const kind = kinds[i % kinds.length];
            // As the backend writes them: only restores, undeletes and purges can be a recipient's
            // (versioning and sharing are the owner's), only a purge can fail or be left unknown,
            // and no AI app reaches any of these changes, so every row came through the web app.
            const fileChange = kind.action === 'RESTORE' || kind.action === 'UNDELETE' || kind.action === 'PURGE';
            const recipient = fileChange && i % 5 === 2;
            const gone = fileChange && i % 23 === 17;
            const purge = kind.action === 'PURGE';
            list.push({
                id: firstId - i,
                at: new Date(newest.getTime() - i * stepMinutes * 60_000).toISOString(),
                ...kind,
                outcome: purge && i % 3 === 0 ? 'FAILED' : purge && i % 5 === 1 ? 'ATTEMPTED' : 'COMPLETED',
                actorKind: recipient || gone ? 'RECIPIENT' : 'OWNER',
                ...(recipient && !gone ? { actorName: 'Rita Moreno', actorEmail: 'rita@example.com' } : {}),
                channel: 'WEB',
            });
        }
        this.activity.set(connectionId, list);
        return list;
    }
}

/** One version in a seeded history. */
export interface MockObjectVersion {
    versionId: string;
    latest: boolean;
    lastModified: string;
    body: string;
}

/** What one `/list/page` request answers at most. */
const LIST_PAGE_SIZE = 1000;

const json = (body: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
});

/** Every handler reads `holder.mock` when it runs, so the backend can be swapped per test. */
export type MockHolder = { mock: WebMockBackend };

export async function installRoutes(target: Pick<Page, 'route'>, holder: MockHolder): Promise<void> {
    // Bootstrap CSRF (APP_INITIALIZER on AppModule). Sets a real cookie so the OTP
    // handlers below can require the header Angular derives from it — without this the
    // whole CSRF chain is untested, and these endpoints are deliberately not exempt.
    await target.route(/\/be\/csrf(\?|$)/, route => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ headerName: 'X-XSRF-TOKEN', parameterName: '_csrf', token: 'mock-csrf' }),
        headers: { 'set-cookie': 'XSRF-TOKEN=mock-csrf; Path=/; SameSite=Lax' },
    }));

    // Which server features the server serves (ServerConfigLoader).
    await target.route(/\/be\/api\/install\/config(\?|$)/, route => holder.mock.installConfig
        ? route.fulfill(json(holder.mock.installConfig))
        : route.fulfill({ status: holder.mock.installConfigStatus, contentType: 'application/json', body: '{}' }));

    // Auth check (isLoggedInGuard) + optional bearer-token fetch
    await target.route(/\/be\/auth\/token(\?|$)/, route => route.fulfill(json({ token: 'mock' })));
    await target.route(/\/be\/auth(\?|$)/, route => route.fulfill(json({
        status: holder.mock.loggedIn,
        ...(holder.mock.consoleFingerprint ? { consoleFingerprint: holder.mock.consoleFingerprint } : {}),
    })));

    // Passwordless email login. Registered after the /be/auth handler
    // because Playwright matches route handlers LIFO — though the /be/auth
    // pattern could not match these paths anyway, since it anchors on `?` or end.
    await target.route(/\/be\/auth\/otp\/request(\?|$)/, async (route, request) => {
        if (request.headers()['x-xsrf-token'] !== 'mock-csrf') {
            // The real backend answers 403, not 401, when the CSRF token is missing.
            await route.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
            return;
        }
        const body = JSON.parse(request.postData() || '{}');
        if (typeof body.email !== 'string' || !body.email.includes('@')) {
            await route.fulfill({ status: 400, contentType: 'application/json', body: '{}' });
            return;
        }
        holder.mock.otpRequests.push(body.email);
        // Always 202, exactly like the real backend — never a signal about the account.
        await route.fulfill({ status: 202, contentType: 'application/json', body: '' });
    });

    await target.route(/\/be\/auth\/otp\/verify-link(\?|$)/, async (route, request) => {
        if (request.headers()['x-xsrf-token'] !== 'mock-csrf') {
            // The real backend answers 403, not 401, when the CSRF token is missing.
            await route.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
            return;
        }
        const body = JSON.parse(request.postData() || '{}');
        if (body.token !== holder.mock.validLinkToken) {
            await route.fulfill({
                status: 401,
                contentType: 'application/json',
                body: JSON.stringify({ success: false, error: 'Invalid or expired link' }),
            });
            return;
        }
        holder.mock.loggedIn = true;
        await route.fulfill(json({ success: true, sessionId: 'mock-session', user: { email: 'mock@example.com' } }));
    });

    // Anchored on `?` or end, so it cannot swallow /verify-link above.
    await target.route(/\/be\/auth\/otp\/verify(\?|$)/, async (route, request) => {
        if (request.headers()['x-xsrf-token'] !== 'mock-csrf') {
            // The real backend answers 403, not 401, when the CSRF token is missing.
            await route.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
            return;
        }
        const body = JSON.parse(request.postData() || '{}');
        if (body.code !== holder.mock.validCode) {
            await route.fulfill({
                status: 401,
                contentType: 'application/json',
                body: JSON.stringify({ success: false, error: 'Invalid or expired code' }),
            });
            return;
        }
        holder.mock.loggedIn = true;
        await route.fulfill(json({ success: true, sessionId: 'mock-session', user: { email: body.email } }));
    });

    // The token family a packaged client signs in through, CSRF-exempt like the real one.
    // Anchored: /otp is a prefix of /otp/request, and handlers match newest-first.
    await target.route(/\/be\/auth\/token\/otp\/request(\?|$)/, async (route, request) => {
        holder.mock.otpRequests.push(JSON.parse(request.postData() || '{}').email ?? '');
        await route.fulfill({ status: 202, body: '' });
    });
    await target.route(/\/be\/auth\/token\/otp(\?|$)/, async (route, request) => {
        const body = JSON.parse(request.postData() || '{}');
        if (body.code !== holder.mock.validCode) {
            await route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            return;
        }
        // A number or a past date signs in and then fails on the next page load,
        // when hydration rejects the stored token.
        await route.fulfill(json({
            token: 'mock-client-token',
            expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
            user: { email: body.email },
        }));
    });

    // User profile + isRegistrationCompletedGuard
    await target.route(/\/be\/api\/users\/me\/registration(\?|$)/, route =>
        route.fulfill(json({ status: holder.mock.registered })));
    await target.route(/\/be\/api\/users\/me(\?|$)/, async (route, request) => {
        if (request.method() === 'POST') {
            const body = JSON.parse(request.postData() || '{}');
            if (body.acceptedTermsOfService === true) holder.mock.registered = true;
            await route.fulfill(json({}));
            return;
        }
        await route.fulfill(json({
            id: 'mock-user',
            email: 'mock@example.com',
            firstName: 'Mock',
            lastName: 'User',
            registrationCompleted: holder.mock.registered,
            acceptedTermsOfService: holder.mock.registered,
        }));
    });

    // Single-connection GET — DynamicS3ConnectionService.getBuckets first fetches the
    // connection via this endpoint before falling through to the buckets call.
    await target.route(/\/be\/api\/s3\/connections\/[^/?]+(\?|$)/, async (route, request) => {
        const connectionId = new URL(request.url()).pathname.match(/connections\/([^/]+)/)?.[1] ?? '';

        if (request.method() === 'DELETE') {
            const at = holder.mock.connections.findIndex(c => c.connectionId === connectionId);
            if (at < 0) {
                await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
                return;
            }
            holder.mock.connections.splice(at, 1);
            await route.fulfill({ status: 204, body: '' });
            return;
        }
        if (request.method() === 'PUT') {
            // Update returns the CORS outcome array; like the GET path below it
            // intentionally does not persist (no spec needs it).
            await route.fulfill(json(holder.mock.corsOutcomes));
            return;
        }
        // Shared connections resolve here too: BucketSelectorComponent fetches the
        // connection through this endpoint before it can emit a storage descriptor, so a
        // 404 here means a recipient never gets an explorer at all.
        const connection = holder.mock.connections.find(c => c.connectionId === connectionId)
            ?? holder.mock.sharedConnections.find(c => c.connectionId === connectionId);
        if (!connection) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        await route.fulfill(json(connection));
    });

    // Buckets per connection — Playwright matches route handlers in LIFO
    // order, so register this AFTER the single-connection handler to ensure the
    // more specific `/buckets` pattern is checked first.
    await target.route(/\/be\/api\/s3\/connections\/[^/?]+\/buckets/, async (route, request) => {
        const match = new URL(request.url()).pathname.match(/connections\/([^/]+)\/buckets/);
        const connectionId = match?.[1] ?? '';
        if (request.method() === 'POST') {
            const body = request.postDataJSON() as { name: string; region?: string };
            holder.mock.bucketCreateRequests.push({ connectionId, body });
            const refusal = holder.mock.bucketCreateRefusal;
            if (refusal) {
                await route.fulfill({ ...json({ status: refusal.status, error: 'Refused', s3ErrorCode: refusal.s3ErrorCode }),
                    status: refusal.status });
                return;
            }
            holder.mock.setBuckets(connectionId, [...holder.mock.getBuckets(connectionId), body.name].sort());
            await route.fulfill(json({ name: body.name, region: body.region ?? null, cors: holder.mock.bucketCreateCors }));
            return;
        }
        await route.fulfill(json(holder.mock.getBuckets(connectionId)));
    });

    // Apply CORS — per-bucket outcome array. With ?bucket= it is one
    // bucket's: GET reads its rule (none for this app), POST adds it.
    await target.route(/\/be\/api\/s3\/connections\/[^/?]+\/cors(\?|$)/, async (route, request) => {
        const bucket = new URL(request.url()).searchParams.get('bucket');
        if (bucket) {
            await route.fulfill(json({ bucket, status: request.method() === 'GET' ? 'NOT_CONFIGURED' : 'CONFIGURED', error: null }));
            return;
        }
        await route.fulfill(json(holder.mock.corsOutcomes));
    });

    // Connection list / create / test
    await target.route(/\/be\/api\/s3\/connections(\?|$)/, async (route, request) => {
        const url = new URL(request.url());
        const method = request.method();

        if (method === 'GET') {
            await route.fulfill(json(url.searchParams.get('include') === 'shared'
                ? [...holder.mock.connections, ...holder.mock.sharedConnections]
                : holder.mock.connections));
            return;
        }

        if (method === 'POST') {
            const body = JSON.parse(request.postData() || '{}');
            if (url.searchParams.get('checkConnection') === 'true') {
                // TestConnectionResult — unscoped mode with per-bucket CORS fields.
                await route.fulfill(json({ mode: 'unscoped', buckets: holder.mock.testBuckets }));
                return;
            }
            const created = holder.mock.seedConnection(body);
            await route.fulfill(json({ connection: created, corsOutcomes: holder.mock.corsOutcomes }));
            return;
        }

        await route.fulfill(json({}));
    });

    // Connection shares — list / grant.
    await target.route(/\/be\/api\/s3\/shares(\?|$)/, async (route, request) => {
        if (request.method() === 'POST') {
            const body = JSON.parse(request.postData() || '{}');
            if (!holdsMockHistory(body.permission, body.history)) {
                await route.fulfill({ status: 400, contentType: 'application/json', body: '{}' });
                return;
            }
            const created: MockConnectionShare = {
                shareId: randomUUID(),
                connectionId: body.connectionId,
                recipientEmail: body.recipientEmail,
                bucket: body.bucket,
                keyPrefix: body.keyPrefix,
                permission: body.permission,
                history: clampMockHistory(body.permission, body.history),
                createdAt: new Date().toISOString(),
                // The real backend sends the mail after responding, so a fresh grant is
                // never SENT yet.
                notifiedAt: null,
                notifyStatus: 'PENDING',
                // A fresh grant is an unanswered invitation, not access — see acceptedAt's doc.
                acceptedAt: null,
            };
            holder.mock.shares.push(created);
            await route.fulfill(json(created));
            return;
        }
        const connectionId = new URL(request.url()).searchParams.get('connectionId');
        await route.fulfill(json((connectionId
            ? holder.mock.shares.filter(s => s.connectionId === connectionId)
            : holder.mock.shares).map(withHistory)));
    });

    // One share — permission change / revoke.
    await target.route(/\/be\/api\/s3\/shares\/[^/?]+(\?|$)/, async (route, request) => {
        const shareId = new URL(request.url()).pathname.match(/shares\/([^/]+)/)?.[1] ?? '';
        const index = holder.mock.shares.findIndex(s => s.shareId === shareId);
        if (index === -1) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        if (request.method() === 'DELETE') {
            holder.mock.shares.splice(index, 1);
            await route.fulfill({ status: 204, body: '' });
            return;
        }
        const body = JSON.parse(request.postData() || '{}');
        if (!holdsMockHistory(body.permission, body.history)) {
            await route.fulfill({ status: 400, contentType: 'application/json', body: '{}' });
            return;
        }
        // Left out, history keeps what the share had, lowered to what the new level holds.
        const current = holder.mock.shares[index];
        holder.mock.shares[index] = {
            ...current,
            permission: body.permission,
            history: clampMockHistory(body.permission, body.history ?? current.history),
        };
        await route.fulfill(json(holder.mock.shares[index]));
    });

    // Accept / decline a received invitation, and leave a connection already accepted —
    // decline and leave are the same call. Registered before the pending-list handler
    // below; see the note there for why the order matters.
    await target.route(/\/be\/api\/s3\/shares\/received\/[^/?]+(\/accept)?(\?|$)/, async (route, request) => {
        const match = new URL(request.url()).pathname.match(/received\/([^/]+)(\/accept)?$/);
        const connectionId = match?.[1] ?? '';
        const isAccept = !!match?.[2];

        if (request.method() === 'POST' && isAccept) {
            const at = holder.mock.pendingInvitations.findIndex(i => i.connectionId === connectionId);
            if (at < 0) {
                await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
                return;
            }
            const [invitation] = holder.mock.pendingInvitations.splice(at, 1);
            holder.mock.sharedConnections.push(toSharedConnection(invitation));
            await route.fulfill({ status: 204, body: '' });
            return;
        }

        if (request.method() === 'DELETE') {
            const pendingAt = holder.mock.pendingInvitations.findIndex(i => i.connectionId === connectionId);
            if (pendingAt >= 0) {
                holder.mock.pendingInvitations.splice(pendingAt, 1);
                await route.fulfill({ status: 204, body: '' });
                return;
            }
            const sharedAt = holder.mock.sharedConnections.findIndex(c => c.connectionId === connectionId);
            if (sharedAt >= 0) {
                holder.mock.sharedConnections.splice(sharedAt, 1);
                await route.fulfill({ status: 204, body: '' });
                return;
            }
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }

        await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    });

    // Pending invitations list. Registered LAST: Playwright matches route handlers LIFO,
    // and the accept/decline pattern above (/shares/received/[^/?]+(\?|$)) also matches
    // /shares/received/pending, so this has to be checked first.
    await target.route(/\/be\/api\/s3\/shares\/received\/pending(\?|$)/, async route => {
        await route.fulfill(json(holder.mock.pendingInvitations));
    });

    // The paged listing the app calls: at most 1000 per page, as the backend answers;
    // the token is the next page's offset. A folders page answers the same
    // rows, and the folder tree filters them.
    // One item described without paging its folder (the server's `GET /connections/{id}/item`), from the
    // keys seedBucketKeys seeded: a slashed key asks for the folder alone, a bare one for the object
    // and then the folder of that name.
    await target.route(/\/be\/api\/s3\/connections\/[^/?]+\/item(\?|$)/, async (route, request) => {
        const url = new URL(request.url());
        const connectionId = decodeURIComponent(url.pathname.split('/').slice(-2)[0]);
        const bucket = url.searchParams.get('bucket') ?? '';
        const key = url.searchParams.get('key') ?? '';
        const all = holder.mock.getRecursiveListing(connectionId, bucket, '');
        const bare = key.replace(/\/$/, '');
        const object = key.endsWith('/') ? undefined : all.find(o => o.key === bare);
        const folder = all.some(o => o.key.startsWith(`${bare}/`));
        await route.fulfill(json(object
            ? { exists: true, isFolder: false, size: object.size, lastModified: object.lastModified }
            : { exists: folder, ...(folder ? { isFolder: true } : {}) }));
    });

    await target.route(/\/be\/api\/s3\/list\/page(\?|$)/, async (route, request) => {
        const url = new URL(request.url());
        const connectionId = url.searchParams.get('connectionId') ?? '';
        const bucket = url.searchParams.get('bucket') ?? '';
        const path = url.searchParams.get('path') ?? '';
        const rows = url.searchParams.get('mode') === 'all'
            ? holder.mock.getRecursiveListing(connectionId, bucket, path)
            : holder.mock.getListing(connectionId, bucket, path);
        const start = Number(url.searchParams.get('continuationToken') ?? 0);
        const end = start + LIST_PAGE_SIZE;
        await route.fulfill(json({
            items: rows.slice(start, end),
            nextContinuationToken: end < rows.length ? String(end) : null,
        }));
    });

    // The text viewer reads a file's bytes through the backend. Anything else on this path (a
    // save is a POST) goes on to whatever route comes next.
    await target.route(/\/be\/api\/s3\/object\/content(\?|$)/, async (route, request) => {
        if (request.method() !== 'GET') {
            await route.fallback();
            return;
        }
        const url = new URL(request.url());
        const body = holder.mock.getObjectContent(url.searchParams.get('connectionId') ?? '',
            url.searchParams.get('bucket') ?? '', url.searchParams.get('key') ?? '');
        await route.fulfill(body === undefined
            ? { status: 404, contentType: 'application/json', body: '{}' }
            : { status: 200, contentType: 'application/octet-stream', body });
    });

    // A restore, recorded so a spec can check what was asked; the server's restore E2E covers the copy itself.
    await target.route(/\/be\/api\/s3\/object\/versions\/restore(\?|$)/, async (route, request) => {
        if (request.method() !== 'POST') { await route.fallback(); return; }
        const url = new URL(request.url());
        const body = request.postDataJSON() as { key: string; versionId: string };
        const replaced = holder.mock.getVersions(url.searchParams.get('connectionId') ?? '',
            url.searchParams.get('bucket') ?? '', body.key).find(version => version.latest)?.versionId;
        const restored = holder.mock.restoreVersion(url.searchParams.get('connectionId') ?? '',
            url.searchParams.get('bucket') ?? '', body.key, body.versionId);
        await route.fulfill(restored
            ? json({ key: body.key, versionId: restored.versionId, etag: `"${restored.versionId}"`, size: restored.body.length,
                lastModified: restored.lastModified, restoredFromVersionId: body.versionId,
                ...(replaced ? { replacedVersionId: replaced } : {}) })
            : { status: 404, contentType: 'application/json', body: '{}' });
    });

    // Version history's reads (backend/docs/design-notes/versioning.md).
    await target.route(/\/be\/api\/s3\/object\/versions(\/content|\/metadata|\/link)?(\?|$)/, async (route, request) => {
        const url = new URL(request.url());
        const versions = holder.mock.getVersions(url.searchParams.get('connectionId') ?? '',
            url.searchParams.get('bucket') ?? '', url.searchParams.get('key') ?? '');
        const read = /\/versions\/(content|metadata|link)/.exec(url.pathname)?.[1];
        if (!read) {
            await route.fulfill(json({
                versions: versions.map(({ body, ...version }) => ({ key: url.searchParams.get('key'), deleteMarker: false,
                    size: body.length, etag: `"${version.versionId}"`, storageClass: 'STANDARD', ...version })),
                folders: [], nextKeyMarker: null, nextVersionIdMarker: null,
            }));
            return;
        }
        const version = versions.find(entry => entry.versionId === url.searchParams.get('versionId'));
        if (!version || read === 'link') {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        await route.fulfill(read === 'content'
            ? { status: 200, contentType: 'application/octet-stream', body: version.body }
            : json({ metadata: [{ key: 'Content-Type', value: 'text/plain' }, { key: 'x-amz-version-id', value: version.versionId }],
                userMetadata: [] }));
    });

    // Maintenance. The two GETs live on paths the create/presign/abort handlers do
    // not share, so a backend without them answers 404, which the app reads as "not yet".
    await target.route(/\/be\/api\/s3\/object\/multipart\/uploads\/parts(\?|$)/, async (route, request) => {
        if (!holder.mock.maintenanceEndpoints) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        const url = new URL(request.url());
        const key = `${url.searchParams.get('connectionId')}|${url.searchParams.get('bucket')}`;
        const upload = (holder.mock.unfinishedUploads.get(key) ?? []).find(u => u.uploadId === url.searchParams.get('uploadId'));
        await route.fulfill(json(upload?.parts ?? { partCount: 0, bytes: 0 }));
    });

    await target.route(/\/be\/api\/s3\/object\/multipart\/uploads(\?|$)/, async (route, request) => {
        if (!holder.mock.maintenanceEndpoints) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        const url = new URL(request.url());
        const key = `${url.searchParams.get('connectionId')}|${url.searchParams.get('bucket')}`;
        const prefix = url.searchParams.get('prefix') ?? '';
        const uploads = (holder.mock.unfinishedUploads.get(key) ?? [])
            .filter(u => u.key.startsWith(prefix))
            .map(({ parts: _parts, ...upload }) => upload);
        await route.fulfill(json(uploads));
    });

    await target.route(/\/be\/api\/s3\/object\/multipart(\?|$)/, async (route, request) => {
        if (request.method() !== 'DELETE') {
            await route.fallback();
            return;
        }
        const url = new URL(request.url());
        const key = `${url.searchParams.get('connectionId')}|${url.searchParams.get('bucket')}`;
        const uploadId = url.searchParams.get('uploadId') ?? '';
        const remaining = (holder.mock.unfinishedUploads.get(key) ?? []).filter(u => u.uploadId !== uploadId);
        holder.mock.unfinishedUploads.set(key, remaining);
        holder.mock.abortedUploads.push(uploadId);
        await route.fulfill({ status: 204, body: '' });
    });

    // Bucket exposure; 404 when the backend predates it.
    await target.route(/\/be\/api\/s3\/object\/bucket\/exposure(\?|$)/, async (route, request) => {
        if (!holder.mock.maintenanceEndpoints) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        const url = new URL(request.url());
        const connectionId = url.searchParams.get('connectionId') ?? '';
        const bucket = url.searchParams.get('bucket') ?? '';
        const exposure = holder.mock.getExposure(connectionId, bucket) ?? {
            bucket, listing: 'unknown', objects: 'unknown', checkedAt: new Date().toISOString(),
        };
        await route.fulfill(json(exposure));
    });

    // Bucket size; 404 when the backend predates it.
    await target.route(/\/be\/api\/s3\/object\/bucket\/size(\?|$)/, async (route, request) => {
        if (!holder.mock.maintenanceEndpoints) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        const url = new URL(request.url());
        const bucket = url.searchParams.get('bucket') ?? '';
        const key = `${url.searchParams.get('connectionId')}|${bucket}`;
        const chunks = holder.mock.sizeChunks.get(key) ?? [{ bucket, bytes: 0, objects: 0 }];
        const token = url.searchParams.get('continuationToken');
        await route.fulfill(json(chunks[token ? Number(token) : 0] ?? { bucket, bytes: 0, objects: 0 }));
    });

    // Mirror of the size route above. An unseeded metrics read is not a case any spec asserts on,
    // so a 404 says "nothing to report" honestly rather than inventing a figure.
    await target.route(/\/be\/api\/s3\/object\/bucket\/metrics(\?|$)/, async (route, request) => {
        if (!holder.mock.maintenanceEndpoints) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        const url = new URL(request.url());
        const key = `${url.searchParams.get('connectionId')}|${url.searchParams.get('bucket')}`;
        const metrics = holder.mock.bucketMetrics.get(key);
        if (!metrics) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        await route.fulfill(json(metrics));
    });

    await installRecordingsRoutes(target, holder, ZOOM_MOCK);
    await installRecordingsRoutes(target, holder, WEBEX_MOCK);

    await target.route(/\/be\/api\/mcp\/settings(\?|$)/, route =>
        route.fulfill(json({ auditLogEnabled: holder.mock.auditLogEnabled })));

    // The activity log (the server's /api/mcp/audit-log).
    await target.route(/\/be\/api\/mcp\/audit-log\/export(\?|$)/, async (route, request) => {
        if (!holder.mock.auditLogEndpoints) return route.fulfill({ status: 404 });
        const url = new URL(request.url());
        holder.mock.auditLogExports.push(url.search);
        const quote = (value: string | null) => value === null ? '' : `"${value.replace(/"/g, '""')}"`;
        const lines = auditLogMatching(holder.mock.auditLog, url).map(row => [
            row.createdAt, quote(row.action), row.outcome, row.durationMs, quote(row.tokenName), row.tokenKind ?? '',
            row.tokenId ?? '', quote(row.connectionName), row.connectionId ?? '', quote(row.bucket),
            quote(row.objectKey), quote(row.target), row.id,
        ].join(','));
        const header = 'time_utc,action,outcome,duration_ms,token_name,token_kind,token_id,connection_name,'
            + 'connection_id,bucket,object_key,target,entry_id';
        await route.fulfill({
            status: 200,
            headers: { 'Content-Type': 'text/csv; charset=utf-8', 'X-Audit-Log-Truncated': 'false' },
            body: '\uFEFF' + [header, ...lines].join('\r\n') + '\r\n',
        });
    });
    await target.route(/\/be\/api\/mcp\/audit-log\/actions(\?|$)/, route => {
        if (!holder.mock.auditLogEndpoints) return route.fulfill({ status: 404 });
        return route.fulfill(json([...new Set(holder.mock.auditLog.map(row => row.action))].sort()));
    });
    await target.route(/\/be\/api\/mcp\/audit-log(\?|$)/, async (route, request) => {
        if (!holder.mock.auditLogEndpoints) return route.fulfill({ status: 404 });
        const url = new URL(request.url());
        holder.mock.auditLogRequests.push(url.search);
        const rows = auditLogMatching(holder.mock.auditLog, url);
        // The cursor is the index of the next row: a lookup, so a retried page answers the same rows.
        const start = Number(url.searchParams.get('cursor') ?? '0');
        const size = Number(url.searchParams.get('size') ?? '50');
        const items = rows.slice(start, start + size);
        const next = start + size < rows.length ? String(start + size) : null;
        await route.fulfill(json({ items, nextCursor: next }));
    });

    // A connection's activity (the server's /api/s3/activity): the owner's only.
    await target.route(/\/be\/api\/s3\/activity(\?|$)/, async (route, request) => {
        const url = new URL(request.url());
        holder.mock.activityRequests.push(url.search);
        const connectionId = url.searchParams.get('connectionId') ?? '';
        const owned = holder.mock.connections.some(c => c.connectionId === connectionId && c['owned'] !== false);
        if (!holder.mock.activityEndpoints || !owned) return route.fulfill({ status: 404 });
        const before = url.searchParams.get('before');
        const limit = Number(url.searchParams.get('limit') ?? '50');
        const older = (holder.mock.activity.get(connectionId) ?? [])
            .filter(entry => before === null || entry.id < Number(before));
        const entries = older.slice(0, limit);
        const nextBefore = older.length > limit ? entries[entries.length - 1].id : null;
        await route.fulfill(json({ entries, nextBefore }));
    });

    // MCP token list / create — POST always mints the same fixed plaintext, since
    // the only spec exercising it asserts on that exact value.
    await target.route(/\/be\/api\/mcp\/tokens(\?|$)/, async (route, request) => {
        if (request.method() === 'POST') {
            const body = request.postDataJSON() as { expiresAt?: string };
            holder.mock.mcpTokenRequests.push(body);
            await route.fulfill(json({
                id: 'a2', name: 'new', scope: 'READ', token: 'svmcp_e2e_secret', expiresAt: body.expiresAt,
            }));
            return;
        }
        await route.fulfill(json(holder.mock.mcpTokens));
    });
    await target.route(/\/be\/api\/mcp\/tokens\/on-my-connections(\?|$)/,
        route => route.fulfill(json(holder.mock.mcpTokensOnMyConnections)));
    // Registered after the list route, so Playwright (last registered first) asks these first.
    await target.route(/\/be\/api\/mcp\/tokens\/[^/?]+(\/scopes(\/[^/?]+)?)?(\?|$)/, async (route, request) => {
        const [, id, scopes, scopeId] = /\/mcp\/tokens\/([^/?]+)(\/scopes)?(?:\/([^/?]+))?/.exec(request.url())!;
        if (id === 'on-my-connections') {
            await route.fallback();
            return;
        }
        const token = holder.mock.mcpTokens.find(t => t.id === id);
        if (!token) {
            await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
            return;
        }
        if (!scopes && request.method() === 'DELETE') {
            token.revokedAt = new Date().toISOString();
            await route.fulfill({ status: 204 });
            return;
        }
        if (scopes && request.method() === 'POST') {
            const body = request.postDataJSON() as { connectionId: string; bucket?: string; keyPrefix?: string };
            token.scopes = [...(token.scopes ?? []), { id: randomUUID(), ...body }];
        } else if (scopes && request.method() === 'DELETE') {
            token.scopes = (token.scopes ?? []).filter(scope => scope.id !== scopeId);
        }
        await route.fulfill(json(token));
    });
    await target.route(/\/be\/api\/mcp\/suggested-place(\?|$)/, async (route, request) => {
        if (request.method() === 'PUT') {
            holder.mock.suggestedPlace = request.postDataJSON();
            await route.fulfill({ status: 204 });
            return;
        }
        if (request.method() === 'DELETE') {
            holder.mock.suggestedPlace = null;
            await route.fulfill({ status: 204 });
            return;
        }
        await route.fulfill(json(holder.mock.suggestedPlace));
    });
    await target.route(/\/be\/api\/public-links(\?|$)/, async (route, request) => {
        if (request.method() !== 'GET') {
            await route.fallback();
            return;
        }
        await route.fulfill(json(holder.mock.publicLinks));
    });
    await target.route(/\/be\/api\/mcp\/oauth\/clients(\?|$)/, route => route.fulfill(json(holder.mock.mcpOAuthClient)));

    await installAssistantRoutes(target, () => holder.mock.assistant);
}

/** The rows a log request's filters match, as the server filters them. */
function auditLogMatching(rows: MockAuditLogEntry[], url: URL): MockAuditLogEntry[] {
    const params = url.searchParams;
    const from = params.get('from');
    const to = params.get('to');
    const outcomes = params.getAll('outcome');
    const actions = params.getAll('action');
    const tokens = params.getAll('tokenId');
    const connections = params.getAll('connectionId');
    const bucket = params.get('bucket');
    const q = params.get('q')?.toLowerCase();
    return rows.filter(row =>
        (!from || row.createdAt >= from)
        && (!to || row.createdAt < to)
        && (!outcomes.length || outcomes.includes(row.outcome))
        && (!actions.length || actions.includes(row.action))
        && (!tokens.length || tokens.includes(row.tokenId ?? 'none'))
        && (!connections.length || (row.connectionId !== null && connections.includes(row.connectionId)))
        && (!bucket || row.bucket === bucket)
        && (!q || `${row.objectKey ?? ''} ${row.target ?? ''}`.toLowerCase().includes(q)));
}

/** Where a recordings provider's mock keeps its state, and how its listing differs. */
type RecordingsMock = {
    route: 'zoom' | 'webex';
    /** Its routes, and a path's part up to `{cid}`: literals, so no regex is built from data. */
    routes: RegExp;
    routeBase: RegExp;
    availability(mock: WebMockBackend): { personal: boolean; company: boolean };
    meetings(mock: WebMockBackend): MockZoomMeeting[];
    trashed(mock: WebMockBackend): string[];
    /** A month's listing names every file (Zoom) or the video alone (Webex). */
    listsAllFiles: boolean;
    /** One file can move to the trash (Zoom), or only the whole recording (Webex). */
    perFileTrash: boolean;
};

const ZOOM_MOCK: RecordingsMock = {
    route: 'zoom', routes: /\/be\/api\/zoom\//, routeBase: /^.*\/api\/zoom\/[^/]+/,
    availability: m => m.zoomAvailability, meetings: m => m.zoomMeetings, trashed: m => m.zoomTrashed,
    listsAllFiles: true, perFileTrash: true,
};

const WEBEX_MOCK: RecordingsMock = {
    route: 'webex', routes: /\/be\/api\/webex\//, routeBase: /^.*\/api\/webex\/[^/]+/,
    availability: m => m.webexAvailability, meetings: m => m.webexMeetings,
    trashed: m => m.webexTrashed, listsAllFiles: false, perFileTrash: false,
};

/** The meetings one side of the provider shows: each with only the files on that side. */
function zoomSide(meetings: MockZoomMeeting[], trash: boolean): MockZoomMeeting[] {
    return meetings
        .map(meeting => ({ ...meeting, files: meeting.files.filter(f => !!f.trashed === trash) }))
        .filter(meeting => meeting.files.length > 0);
}

/** The wire shape: the seeded content and trash flag stay in the mock. */
function zoomWire(meeting: MockZoomMeeting): unknown {
    return { ...meeting, files: meeting.files.map(({ content: _content, trashed: _trashed, ...file }) => file) };
}

async function installRecordingsRoutes(target: Pick<Page, 'route'>, holder: MockHolder,
                                       provider: RecordingsMock): Promise<void> {
    await target.route(provider.routes, async (route, request) => {
        const url = new URL(request.url());
        const method = request.method();
        const q = url.searchParams;
        const mock = holder.mock;
        const meetings = provider.meetings(mock);
        if (url.pathname.endsWith(`/api/${provider.route}/availability`)) {
            await route.fulfill(json(provider.availability(mock)));
            return;
        }
        const path = url.pathname.replace(provider.routeBase, '');
        const trash = q.get('trash') === 'true';
        const year = Number(q.get('year'));
        const month = Number(q.get('month'));
        const stored = () => meetings.find(m => m.uuid === q.get('meeting'));
        const startOf = (m: MockZoomMeeting) => new Date(m.startTime);
        // A provider that trashes whole recordings (Webex) refuses a single file, as its backend does.
        if (method === 'DELETE' && path === '/file' && !provider.perFileTrash) {
            await route.fulfill({ status: 400, contentType: 'application/json', body: '{}' });
            return;
        }
        switch (`${method} ${path}`) {
            case 'GET /users':
                await route.fulfill(json({ users: [{ id: 'me', email: 'me@example.com', name: 'Me' }] }));
                return;
            case 'GET /years': {
                const years = [...new Set(meetings.map(m => startOf(m).getUTCFullYear()))].sort((a, b) => b - a);
                await route.fulfill(json({ years }));
                return;
            }
            case 'GET /months': {
                const counts = new Map<number, number>();
                for (const m of zoomSide(meetings, trash).filter(m => startOf(m).getUTCFullYear() === year)) {
                    const at = startOf(m).getUTCMonth() + 1;
                    counts.set(at, (counts.get(at) ?? 0) + 1);
                }
                await route.fulfill(json({ months: [...counts].sort((a, b) => b[0] - a[0])
                    .map(([m, count]) => ({ month: m, count })) }));
                return;
            }
            case 'GET /meetings':
                await route.fulfill(json({ meetings: zoomSide(meetings, trash)
                    .filter(m => startOf(m).getUTCFullYear() === year && startOf(m).getUTCMonth() + 1 === month)
                    .map(m => provider.listsAllFiles ? m : { ...m, files: m.files.filter(f => f.kind === 'VIDEO') })
                    // Webex calls every file of a recording in its recycle bin 'deleted'; Zoom's stay 'completed'.
                    .map(m => trash && !provider.perFileTrash
                        ? { ...m, files: m.files.map(f => ({ ...f, status: 'deleted' })) } : m)
                    .map(zoomWire) }));
                return;
            case 'GET /meeting': {
                const meeting = zoomSide(meetings, false).find(m => m.uuid === q.get('meeting'));
                await route.fulfill(meeting ? json(zoomWire(meeting)) : { status: 404, contentType: 'application/json', body: '{}' });
                return;
            }
            case 'GET /file/link':
                await route.fulfill(json({ url: 'data:video/mp4;base64,' }));
                return;
            case 'GET /file/content': {
                const file = stored()?.files.find(f => f.id === q.get('file'));
                await route.fulfill(file
                    ? { status: 200, contentType: 'text/plain', body: file.content ?? '' }
                    : { status: 404, body: '' });
                return;
            }
            case 'DELETE /file':
            case 'DELETE /meeting':
            case 'POST /restore': {
                const restoring = method === 'POST';
                const fileId = q.get('file');
                for (const file of stored()?.files ?? []) {
                    if (!fileId || file.id === fileId) {
                        file.trashed = !restoring;
                    }
                }
                provider.trashed(mock).push(`${restoring ? 'restore' : 'trash'}:${q.get('meeting')}:${fileId ?? '*'}`);
                await route.fulfill({ status: 204, body: '' });
                return;
            }
            default:
                // GET /archive and anything not modelled: no rule, nothing there.
                await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
        }
    });
}

/** Opens the explorer on one account connection over `mockBackend.seededKeys`. */
export type WebOpenSeeded = () => Promise<void>;

/** The bucket a mock connection lists unless a spec sets others. */
export const MOCK_BUCKET = 'mock-bucket';
/** An account connection the mock serves; spread it and set `connectionName`. */
export const MOCK_CONNECTION = {
    connectionName: 'e2e seeded',
    accessKey: 'AKIAEXAMPLE',
    secretKey: 'mockSecretKey',
    serviceEndpoint: 'https://s3.example.com',
    pathStyle: true,
    region: 'us-east-1',
    type: 'cloud' as const,
};

type Fixtures = {
    /** The saved view a page starts on (`kv:explorer_view`); set it with `test.use`. */
    explorerView: 'tree-table' | 'explorer';
    mockBackend: WebMockBackend;
    /** The web counterpart of the extension fixture's `openSeeded`. */
    openSeeded: WebOpenSeeded;
    /** `openSeeded`, then the view toggle. */
    openSeededExplorerView: WebOpenSeeded;
};

export const test = base.extend<Fixtures>({
    // Most specs address the tree-table's DOM.
    explorerView: ['tree-table', { option: true }],

    mockBackend: async ({ page, explorerView }, use) => {
        const mock = new WebMockBackend();
        // Only when unset -- this runs on every navigation, and overwriting would undo a
        // view the test itself selected the moment it reloaded.
        await page.addInitScript(view => {
            if (localStorage.getItem('kv:explorer_view') === null) {
                localStorage.setItem('kv:explorer_view', JSON.stringify(view));
            }
        }, explorerView);
        await installRoutes(page, { mock });
        await use(mock);
    },

    openSeeded: async ({ page, mockBackend }, use) => {
        await use(async () => {
            const id = mockBackend.seedConnection(MOCK_CONNECTION).connectionId!;
            mockBackend.seedBucketKeys(id, MOCK_BUCKET, mockBackend.seededKeys);
            await page.goto(`/s3-explorer?open=${id}`);
            await expect(page.locator(sel.explorerTree)).toBeVisible({ timeout: 15_000 });
        });
    },

    openSeededExplorerView: async ({ page, openSeeded }, use) => {
        await use(async () => {
            await openSeeded();
            await openExplorerView(page);
        });
    },
});

export { expect };
