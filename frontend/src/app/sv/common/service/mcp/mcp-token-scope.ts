import { McpTokenScope } from '../dto/McpToken';
import { AccessLevel, MAX_KEY_PREFIX_LENGTH, SharedScope } from '../../../storage-manager/service/dto/connection-share';
import { strongerLevel, weakestPermission } from '../../../storage-manager/common/access-level';
import { shareScopeLabel } from '../../../storage-manager/common/share-scope';
import { addTrailingSlashIfStringIsNotEmpty } from '../../../storage-manager/common/key-path';

/** The server's @Size on CreateMcpTokenRequest.scopes. */
export const MAX_TOKEN_SCOPES = 50;
/** The server's @Size on McpTokenScopeDto.bucket. */
export const MAX_TOKEN_BUCKET_LENGTH = 255;

/** One row of the dialog, as typed. */
export interface McpScopeDraft {
    connectionId: string | null;
    bucket: string | null;
    keyPrefix: string | null;
}

export type McpScopeDraftError = 'connectionRequired' | 'prefixNeedsBucket' | 'prefixOnlySlashes'
    | 'bucketHasSlash' | 'bucketTooLong' | 'prefixTooLong';

/** Any run of whitespace and slashes, in any order, as the server strips it: '/ /team' and ' /team'
 *  must not keep a slash that matches no key. \u0085 (NEXT LINE) by name: Java's Unicode \s
 *  has it and JavaScript's does not. */
const LEADING_SPACES_AND_SLASHES = /^[\s\u0085/]+/;

/**
 * The folder as the server stores it: leading whitespace and slashes stripped, trimmed, one trailing
 * slash. Mirrored here so the dialog can recognise two rows the server would store as one — a
 * duplicate is a 400.
 */
export function normalizeKeyPrefix(raw: string | null | undefined): string {
    return addTrailingSlashIfStringIsNotEmpty((raw ?? '').replace(LEADING_SPACES_AND_SLASHES, '').trim());
}

/** What has been typed toward a folder, for looking one up: leading whitespace and slashes gone,
 *  the rest kept, since the name may still be half typed. */
export function typedFolder(raw: string | null | undefined): string {
    return (raw ?? '').replace(LEADING_SPACES_AND_SLASHES, '');
}

/** The request entry for a row. Blank fields are omitted, since the server refuses a blank bucket. */
export function toTokenScope(draft: McpScopeDraft): McpTokenScope {
    const bucket = (draft.bucket ?? '').trim();
    const keyPrefix = bucket ? normalizeKeyPrefix(draft.keyPrefix) : '';
    return {
        connectionId: draft.connectionId!,
        ...(bucket ? { bucket } : {}),
        ...(keyPrefix ? { keyPrefix } : {}),
    };
}

/** What the server would refuse in this row, checked before the request so the refusal has words. */
export function draftError(draft: McpScopeDraft): McpScopeDraftError | null {
    if (!draft.connectionId) return 'connectionRequired';
    const bucket = (draft.bucket ?? '').trim();
    const prefix = normalizeKeyPrefix(draft.keyPrefix);
    if (!bucket && prefix) return 'prefixNeedsBucket';
    // the server refuses it rather than read it as the whole bucket; blank alone is the empty field.
    if ((draft.keyPrefix ?? '').trim() && !prefix) return 'prefixOnlySlashes';
    // Only a typed bucket can carry one, and `media/team` would be minted as a bucket named that.
    if (bucket.includes('/')) return 'bucketHasSlash';
    if (bucket.length > MAX_TOKEN_BUCKET_LENGTH) return 'bucketTooLong';
    if (prefix.length > MAX_KEY_PREFIX_LENGTH) return 'prefixTooLong';
    return null;
}

/** Indexes of rows that repeat an earlier one. The first occurrence is not flagged. */
export function duplicateIndexes(drafts: McpScopeDraft[]): Set<number> {
    const seen = new Set<string>();
    const duplicates = new Set<number>();
    drafts.forEach((draft, index) => {
        if (!draft.connectionId) return;
        // As the server's unique constraint sees it; toTokenScope has already normalised both.
        const scope = toTokenScope(draft);
        const identity = JSON.stringify([scope.connectionId, scope.bucket ?? '', scope.keyPrefix ?? '']);
        if (seen.has(identity)) duplicates.add(index);
        seen.add(identity);
    });
    return duplicates;
}

/**
 * How one scope reads in the token and connected-app lists, in the sharing page's words for the
 * same place. A connection missing from `names` is gone, or no longer shared; names not loaded
 * (null) are not the same claim, so every connection then reads as the neutral "Connection".
 */
export function tokenScopeLabel(scope: McpTokenScope, names: Record<string, string> | null): string {
    const place = shareScopeLabel({ bucket: scope.bucket ?? '', keyPrefix: scope.keyPrefix ?? '' });
    const connection = names ? names[scope.connectionId] ?? 'Unavailable connection' : 'Connection';
    return `${connection} — ${place}`;
}

interface Place {
    bucket: string;
    keyPrefix: string;
}

/** Whether `outer` reaches every key of `inner`. An empty bucket is the whole connection. */
function covers(outer: Place, inner: Place): boolean {
    if (!outer.bucket) return true;
    return outer.bucket === inner.bucket && inner.keyPrefix.startsWith(outer.keyPrefix);
}

function strongest(levels: AccessLevel[]): AccessLevel | undefined {
    return levels.length ? levels.reduce(strongerLevel) : undefined;
}

/**
 * The weakest level a recipient holds anywhere inside one place of a connection shared with them,
 * from the grants on it; 'NONE' when no grant reaches any of it. A key takes the strongest grant
 * that covers it, so the levels inside the place are the level at the place itself and the level
 * at each grant deeper than it — each counting every grant above it, not only those above the
 * place, or a READ folder inside a FULL one would read as a READ cap.
 *
 * @param partial whether some part of the place holds more than `level`.
 */
export function sharedFloor(grants: SharedScope[], draft: McpScopeDraft): { level: AccessLevel | 'NONE'; partial: boolean } {
    const scope = toTokenScope(draft);
    const place: Place = { bucket: scope.bucket ?? '', keyPrefix: scope.keyPrefix ?? '' };
    const levelAt = (at: Place) => strongest(grants.filter(grant => covers(grant, at)).map(grant => grant.permission));
    const outer = levelAt(place);
    // Never undefined: each grant covers itself.
    const inner = grants.filter(grant => covers(place, grant) && !covers(grant, place)).map(grant => levelAt(grant)!);
    const levels = outer ? [outer, ...inner] : inner;
    if (levels.length === 0) return { level: 'NONE', partial: false };
    const level = weakestPermission(levels) as AccessLevel;
    return { level, partial: levels.some(held => held !== level) };
}
