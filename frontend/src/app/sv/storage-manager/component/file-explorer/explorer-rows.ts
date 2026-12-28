import { ExplorerItem } from '../../common/explorer-item';
import { defaultOrder } from '../../common/entry-sort';
import { PlacePermission } from '../../common/access-level';

function unchanged(a: ExplorerItem, b: ExplorerItem): boolean {
    return a.name === b.name && a.isFolder === b.isFolder
        && a.size === b.size && a.lastModified === b.lastModified
        && a.permission === b.permission && a.rank === b.rank && !!a.deleted === !!b.deleted;
}

/**
 * Adds or replaces one row, keeping the order a listing arrives in. Returns the input
 * array untouched when nothing changed, so the table is not re-rendered for a no-op.
 *
 * `folderPermission` is the fallback when neither the row nor the one it replaces has a level.
 */
export function upsertRow(rows: ExplorerItem[], row: ExplorerItem,
                          folderPermission?: PlacePermission): ExplorerItem[] {
    const at = rows.findIndex(existing => existing.id === row.id);
    if (at !== -1) {
        // An absent level reads as the connection maximum, so a synthesised row must never
        // overwrite a known one. `??` would also swallow a leaked null — see permissionAt.
        const known = rows[at].permission === undefined ? folderPermission : rows[at].permission;
        const incoming = row.permission === undefined && known !== undefined
            ? { ...row, permission: known }
            : row;
        if (unchanged(rows[at], incoming)) {
            return rows;
        }
        const next = rows.slice();
        next[at] = incoming;
        return next;
    }
    const fresh = row.permission === undefined && folderPermission !== undefined
        ? { ...row, permission: folderPermission }
        : row;
    const next = rows.slice();
    const before = next.findIndex(existing => defaultOrder(fresh, existing) < 0);
    next.splice(before === -1 ? next.length : before, 0, fresh);
    return next;
}

export function removeRow(rows: ExplorerItem[], id: string): ExplorerItem[] {
    const at = rows.findIndex(row => row.id === id);
    return at === -1 ? rows : [...rows.slice(0, at), ...rows.slice(at + 1)];
}

/**
 * Adds a later page of the folder to the rows on screen, in listing order. A row already there
 * (spliced in by an upload or a copy before its page arrived) keeps its place, not a second one.
 */
export function appendPage(rows: ExplorerItem[], page: ExplorerItem[]): ExplorerItem[] {
    if (page.length === 0) {
        return rows;
    }
    const shown = new Set(rows.map(row => row.id));
    const fresh = page.filter(row => !shown.has(row.id));
    return fresh.length === 0 ? rows : rows.concat(fresh).sort(defaultOrder);
}
