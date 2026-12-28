import { FilePermission, isAppToken, McpToken, McpTokenKind, McpTokenScope } from '../../../common/service/dto/McpToken';
import { McpTokenOnMyConnection } from '../../../common/service/mcp/mcp-token-places.service';
import { tokenStatus } from '../../../common/service/mcp/mcp-token-status';
import { S3Connection } from '../../service/dto/S3Connection';
import { shareScopeLabel } from '../../common/share-scope';
import { connectionNameOf, withDimRuns } from './share-row-model';

/** Who the Shared access page lists: people, AI apps, or both. */
export type SharingType = 'all' | 'people' | 'ai';

export const SHARING_TYPE_OPTIONS: { label: string; value: SharingType }[] = [
    { label: 'All', value: 'all' },
    { label: 'People', value: 'people' },
    { label: 'AI apps', value: 'ai' },
];

/**
 * One place a key or an app reaches, as a row of the Shared access page. A key with several
 * places is several rows, as a person with several grants is. Only keys and apps limited to some
 * places are rows: one that reaches the whole account shares nothing in particular, and is listed
 * on the AI apps page instead.
 */
export interface AiShareRow {
    /** Unique on the page: the token and the place. */
    rowId: string;
    tokenId: string;
    /** The caller's own key or app, which they can revoke here; else someone else's, read-only. */
    own: boolean;
    kind: McpTokenKind;
    name: string;
    /** Who holds someone else's key; null on the caller's own, and for an account with no email. */
    holderEmail: string | null;
    connectionId: string;
    connectionName: string;
    bucket: string;
    keyPrefix: string;
    filePermissions?: FilePermission[];
    scope: McpToken['scope'];
    lastUsedAt: string | null;
    expiresAt: string | null;
    dimConnection: boolean;
    /** The place's id on the caller's own token, to take this place off it alone. */
    scopeId?: string;
    /** How many places the caller's own token reaches: above one, a row removes its place, not the token. */
    placeCount?: number;
}

function placeOf(scope: McpTokenScope): { bucket: string; keyPrefix: string } {
    return { bucket: scope.bucket ?? '', keyPrefix: scope.bucket ? scope.keyPrefix ?? '' : '' };
}

/**
 * @param own the caller's tokens as GET /api/mcp/tokens lists them; revoked, expired, automation
 *     and whole-account ones are left out here, and so is a place on a connection not in
 *     `connections`: one shared with the caller is someone else's to share.
 * @param others the keys of people the caller shared with, on the caller's connections.
 */
export function toAiShareRows(own: McpToken[], others: McpTokenOnMyConnection[], connections: S3Connection[]): AiShareRow[] {
    const byId = new Map<string, string>();
    for (const connection of connections) {
        if (connection.connectionId) byId.set(connection.connectionId, connection.connectionName);
    }

    const rows: AiShareRow[] = [];
    for (const token of own) {
        if (tokenStatus(token) !== 'ACTIVE' || isAppToken(token) || !token.scopes?.length) continue;
        token.scopes.forEach((scope, index) => byId.has(scope.connectionId) && rows.push({
            rowId: `${token.id}:${index}`, tokenId: token.id, own: true, kind: token.kind ?? 'PERSONAL',
            name: token.name, holderEmail: null,
            connectionId: scope.connectionId, connectionName: connectionNameOf(scope.connectionId, byId),
            ...placeOf(scope), filePermissions: token.filePermissions, scope: token.scope,
            lastUsedAt: token.lastUsedAt, expiresAt: token.expiresAt, dimConnection: false,
            scopeId: scope.id, placeCount: token.scopes!.length,
        }));
    }
    for (const token of others) {
        token.scopes.forEach((scope, index) => rows.push({
            rowId: `${token.tokenId}:${index}`, tokenId: token.tokenId, own: false, kind: token.kind,
            name: token.name, holderEmail: token.holderEmail,
            connectionId: scope.connectionId, connectionName: connectionNameOf(scope.connectionId, byId),
            ...placeOf(scope), filePermissions: token.filePermissions, scope: null,
            lastUsedAt: token.lastUsedAt, expiresAt: token.expiresAt, dimConnection: false,
        }));
    }

    rows.sort((a, b) => (
        a.connectionName.toLowerCase().localeCompare(b.connectionName.toLowerCase())
        || a.connectionId.localeCompare(b.connectionId)
        || Number(b.own) - Number(a.own)
        || (a.holderEmail ?? '').toLowerCase().localeCompare((b.holderEmail ?? '').toLowerCase())
        || a.name.toLowerCase().localeCompare(b.name.toLowerCase())
        || a.rowId.localeCompare(b.rowId)
    ));
    return withDimRuns(rows);
}

function matchesText(row: AiShareRow, text: string): boolean {
    return row.name.toLowerCase().includes(text)
        || (row.holderEmail ?? '').toLowerCase().includes(text)
        || row.connectionName.toLowerCase().includes(text)
        || shareScopeLabel(row).toLowerCase().includes(text);
}

export function filterAiShareRows(rows: AiShareRow[], filter: { text: string; connectionId: string | null }): AiShareRow[] {
    const text = filter.text.trim().toLowerCase();
    return withDimRuns(rows.filter(row =>
        (!filter.connectionId || row.connectionId === filter.connectionId)
        && (!text || matchesText(row, text))));
}

/** "1 AI app place", "2 of 5 AI app places". */
export function aiCountLabel(shown: number, total: number): string {
    const noun = (count: number) => `${count} AI app ${count === 1 ? 'place' : 'places'}`;
    return shown === total ? noun(total) : `${shown} of ${noun(total)}`;
}

/** Whether the row's button takes its place off the token rather than ending the token. */
export function removesPlaceOnly(row: AiShareRow): boolean {
    return row.own && !!row.scopeId && (row.placeCount ?? 1) > 1;
}

export function aiRemovePlaceMessage(row: AiShareRow): string {
    const where = row.bucket ? `${shareScopeLabel(row)} on “${row.connectionName}”` : `“${row.connectionName}”`;
    return `${row.name} can no longer reach ${where}. It keeps its other places.`;
}

export function aiRevokeMessage(row: AiShareRow): string {
    const where = row.bucket
        ? `${shareScopeLabel(row)} on “${row.connectionName}”`
        : `all of “${row.connectionName}”`;
    return row.kind === 'OAUTH'
        ? `${row.name} loses access to every place it reaches, ${where} included. To use it again, connect it again from the app.`
        : `Any app using “${row.name}” stops working everywhere it reaches, ${where} included. This cannot be undone.`;
}
