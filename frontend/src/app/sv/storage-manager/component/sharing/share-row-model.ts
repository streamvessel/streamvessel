import { ConnectionShare } from '../../service/dto/connection-share';
import { Connection } from '../../service/dto/connection';
import { ConnectorId } from '../../connectors/connector-id';
import { shareScopeLabel } from '../../common/share-scope';
import { ShareRow } from '../manage-access/share-list.component';
import { historyBadge } from '../../common/access-level';

export interface SharingRow extends ShareRow {
    connectionName: string;
    dimConnection: boolean;
}

export interface SharingFilter {
    text: string;
    /** null is every connection. */
    connectionId: string | null;
}

export interface SharingConnectionOption {
    label: string;
    value: string | null;
}

export function connectionNameOf(connectionId: string, byId: ReadonlyMap<string, string>): string {
    return byId.get(connectionId) ?? `Unknown connection (${connectionId})`;
}

/** Only the row leading a connection's run names it; the rest are dimmed repeats. Filtering
 *  changes which row leads, so every list on screen goes through here rather than inheriting. */
export function withDimRuns<Row extends Pick<SharingRow, 'connectionId' | 'dimConnection'>>(rows: Row[]): Row[] {
    let previousConnectionId: string | null = null;
    return rows.map(row => {
        const dimConnection = row.connectionId === previousConnectionId;
        previousConnectionId = row.connectionId;
        return { ...row, dimConnection };
    });
}

export function toSharingRows(shares: ConnectionShare[], connections: Connection[]): SharingRow[] {
    const byId = new Map<string, string>();
    const connectors = new Map<string, ConnectorId | undefined>();
    for (const connection of connections) {
        if (!connection.connectionId) continue;
        byId.set(connection.connectionId, connection.connectionName);
        connectors.set(connection.connectionId, connection.connector);
    }

    const rows: SharingRow[] = shares.map(share => ({
        ...share,
        connectionName: connectionNameOf(share.connectionId, byId),
        connector: connectors.get(share.connectionId),
        dimConnection: false,
        historyBadge: historyBadge(share.history),
    }));

    rows.sort((a, b) => (
        a.connectionName.toLowerCase().localeCompare(b.connectionName.toLowerCase())
        // Two connections may carry one display name; without this they interleave and the
        // dimmed run below stops meaning "same connection".
        || a.connectionId.localeCompare(b.connectionId)
        || a.recipientEmail.toLowerCase().localeCompare(b.recipientEmail.toLowerCase())
        || a.shareId.localeCompare(b.shareId)
    ));

    return withDimRuns(rows);
}

function matchesText(row: SharingRow, text: string): boolean {
    return row.recipientEmail.toLowerCase().includes(text)
        || row.connectionName.toLowerCase().includes(text)
        || shareScopeLabel(row, row.connector).toLowerCase().includes(text);
}

export function filterSharingRows(rows: SharingRow[], filter: SharingFilter): SharingRow[] {
    const text = filter.text.trim().toLowerCase();
    const kept = rows.filter(row =>
        (!filter.connectionId || row.connectionId === filter.connectionId)
        && (!text || matchesText(row, text)));
    return withDimRuns(kept);
}

export function sharingConnectionOptions(rows: Pick<SharingRow, 'connectionId' | 'connectionName'>[]): SharingConnectionOption[] {
    const byId = new Map<string, string>();
    for (const row of rows) byId.set(row.connectionId, row.connectionName);

    const options = [...byId].map(([value, label]) => ({ label, value }));
    options.sort((a, b) => (
        a.label.toLowerCase().localeCompare(b.label.toLowerCase()) || a.value.localeCompare(b.value)
    ));

    return [{ label: 'All connections', value: null }, ...options];
}

export function grantsLabel(count: number): string {
    return countOf(count, 'grant', 'grants');
}

export function sharingCountLabel(shown: number, total: number): string {
    return shown === total ? grantsLabel(total) : `${shown} of ${grantsLabel(total)}`;
}

/** The page spans every connection, and two of them can share a display name, so a scope on its
 *  own — "Whole connection" most of all — can describe the wrong grant. */
export function grantScopeLabel(share: ShareRow): string {
    return share.bucket
        ? `${shareScopeLabel(share, share.connector)} on “${share.connectionName}”`
        : `all of “${share.connectionName}”`;
}

/** Past this many, naming every scope runs off the screen and the sentence counts instead. */
const MAX_ENUMERATED = 6;
const MAX_NAMED_PEOPLE = 3;

function countOf(count: number, one: string, many: string): string {
    return `${count} ${count === 1 ? one : many}`;
}

function joinWords(parts: string[]): string {
    if (parts.length < 2) return parts[0] ?? '';
    return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function byRecipient(rows: SharingRow[]): Map<string, SharingRow[]> {
    const grouped = new Map<string, SharingRow[]>();
    for (const row of rows) {
        const theirs = grouped.get(row.recipientEmail) ?? [];
        theirs.push(row);
        grouped.set(row.recipientEmail, theirs);
    }
    return grouped;
}

function grantsPhrase(rows: SharingRow[]): string {
    const grouped = byRecipient(rows);
    if (rows.length <= MAX_ENUMERATED) {
        return [...grouped]
            .map(([email, theirs]) => `${email}: ${joinWords(theirs.map(grantScopeLabel))}`)
            .join('; ');
    }
    const people = [...grouped.keys()];
    const named = people.length <= MAX_NAMED_PEOPLE ? joinWords(people)
        : `${people.slice(0, MAX_NAMED_PEOPLE).join(', ')} and `
            + countOf(people.length - MAX_NAMED_PEOPLE, 'other person', 'other people');
    const connections = new Set(rows.map(row => row.connectionId)).size;
    return `${named}, across ${countOf(connections, 'connection', 'connections')}`;
}

export function bulkRevokeMessage(rows: SharingRow[]): string {
    return `This revokes ${grantsLabel(rows.length)} — ${grantsPhrase(rows)}.`
        + ' This cannot be undone.';
}

export function bulkRevokeFailureMessage(rows: SharingRow[]): string {
    return `${grantsLabel(rows.length)} could not be revoked — ${grantsPhrase(rows)}.`
        + ' Nothing changed.';
}
