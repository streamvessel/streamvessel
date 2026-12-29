import { ConnectionScope, toRelativeKey } from '../common/connection-scope';
import { ExplorerItem, parentOf } from '../common/explorer-item';
import { baseName } from '../common/file-types';
import { ConnectorId } from '../connectors/connector-id';
import { rootNoun } from '../connectors/connector-scheme';
import { shareReaches } from '../common/share-scope';
import { McpToken, McpTokenScope } from '../../common/service/dto/McpToken';
import { tokenStatus } from '../../common/service/mcp/mcp-token-status';

/**
 * The one place an AI app is given: a folder, a bucket (no `keyPrefix`) or a whole connection (no
 * `bucket`). `keyPrefix` is the full key, never the shorter path a limited connection shows.
 */
export interface AiPlace {
    connectionId: string;
    bucket?: string;
    keyPrefix?: string;
    /** Absent means 's3'. */
    connector?: ConnectorId;
    /** The folder's, bucket's or connection's name, for titles and the key's default name. */
    name: string;
}

export type AiPlaceKind = 'connection' | 'bucket' | 'container' | 'folder';

export function aiPlaceKind(place: AiPlace): AiPlaceKind {
    return !place.bucket ? 'connection' : place.keyPrefix ? 'folder' : rootNoun(place.connector);
}

/** A folder of the explorer as a place. Its id is the full key already (`ExplorerItem.id`). */
export function aiPlaceOf(scope: ConnectionScope, folder: ExplorerItem): AiPlace {
    return {
        connectionId: scope.connectionId,
        bucket: scope.rootId,
        ...(folder.id ? { keyPrefix: folder.id } : {}),
        ...(scope.connector ? { connector: scope.connector } : {}),
        name: folder.name || scope.rootName || scope.rootId,
    };
}

/** The folder on screen as an item, for the toolbar's "Use with AI apps" with nothing selected. */
export function folderItemAt(scope: ConnectionScope, folderId: string): ExplorerItem {
    return {
        id: folderId,
        parentId: parentOf(folderId),
        name: baseName(folderId) || scope.rootName || scope.rootId,
        displayPath: toRelativeKey(scope, folderId),
        isFolder: true,
        extension: '',
    };
}

/** The place as a token's scope row. */
export function aiScopeOf(place: AiPlace): McpTokenScope {
    return {
        connectionId: place.connectionId,
        ...(place.bucket ? { bucket: place.bucket } : {}),
        ...(place.bucket && place.keyPrefix ? { keyPrefix: place.keyPrefix } : {}),
    };
}

/** How the place reads in a key's default name and the starter prompt: its path, or its bucket. */
export function aiPlaceLabel(place: AiPlace): string {
    return (place.keyPrefix ?? '').replace(/\/$/, '') || place.bucket || place.name;
}

/** The server's limit on a key's name. */
export const MAX_KEY_NAME_LENGTH = 100;

export function defaultKeyName(app: string, place: AiPlace): string {
    return `${app} — ${aiPlaceLabel(place)}`.slice(0, MAX_KEY_NAME_LENGTH);
}

/** Active keys and apps an AI uses: not revoked, not expired, not an automation's app token. */
export function activeAgentTokens(tokens: readonly McpToken[], now: number = Date.now()): McpToken[] {
    return tokens.filter(token => token.purpose !== 'AUTOMATION' && tokenStatus(token, now) === 'ACTIVE');
}

/** A token with no scope rows reaches every connection on the account. */
export function reachesWholeAccount(token: McpToken): boolean {
    return !token.scopes?.length;
}

function scopeReaches(scope: McpTokenScope, place: AiPlace): boolean {
    return scope.connectionId === place.connectionId
        && shareReaches({ bucket: scope.bucket ?? '', keyPrefix: scope.keyPrefix ?? '' }, place.bucket ?? '', place.keyPrefix ?? '');
}

function scopeInside(scope: McpTokenScope, place: AiPlace): boolean {
    if (scope.connectionId !== place.connectionId) return false;
    if (!place.bucket) return true;
    return scope.bucket === place.bucket && (scope.keyPrefix ?? '').startsWith(place.keyPrefix ?? '');
}

export function scopeIsPlace(scope: McpTokenScope, place: AiPlace): boolean {
    return scope.connectionId === place.connectionId && (scope.bucket ?? '') === (place.bucket ?? '')
        && (scope.keyPrefix ?? '') === (place.bucket ? place.keyPrefix ?? '' : '');
}

/** The rows of a token that reach the place: on it or on a folder above it. */
export function scopesReaching(token: McpToken, place: AiPlace): McpTokenScope[] {
    return (token.scopes ?? []).filter(scope => scopeReaches(scope, place));
}

/** What the panel lists: the user's keys and apps limited to places that reach this one, and
 *  those that reach the whole account. */
export interface AiAppsHere {
    here: McpToken[];
    wholeAccount: McpToken[];
}

export function aiAppsHere(tokens: readonly McpToken[], place: AiPlace, now: number = Date.now()): AiAppsHere {
    const active = activeAgentTokens(tokens, now);
    return {
        here: active.filter(token => scopesReaching(token, place).length > 0),
        wholeAccount: active.filter(reachesWholeAccount),
    };
}

/** For the dialog's summary: keys and apps limited to this place or a folder inside it. */
export function aiAppsCount(tokens: readonly McpToken[], place: AiPlace, now: number = Date.now()): { count: number; exact: boolean } {
    const active = activeAgentTokens(tokens, now).filter(token => !reachesWholeAccount(token));
    return {
        count: active.filter(token => token.scopes!.some(scope => scopeInside(scope, place))).length,
        exact: active.some(token => token.scopes!.some(scope => scopeIsPlace(scope, place))),
    };
}

/** Keys and apps that can take this place as one more: limited to places, none of them this one. */
export function tokensToExtend(tokens: readonly McpToken[], place: AiPlace, now: number = Date.now()): McpToken[] {
    return activeAgentTokens(tokens, now)
        .filter(token => !reachesWholeAccount(token) && !token.scopes!.some(scope => scopeIsPlace(scope, place)));
}
