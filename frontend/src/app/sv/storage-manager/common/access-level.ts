import type { Tag } from 'primeng/tag';
import { ACCESS_NAMES, accessPhrase } from '../../common/access-names';
import { AccessLevel } from '../service/dto/connection-share';
import { HistoryAccess } from './history-access';

export type TagSeverity = NonNullable<Tag['severity']>;

/** The order every level control shows: the line from Read only to Full, then Upload only apart. */
const ACCESS_LEVELS: readonly AccessLevel[] = ['READ', 'WRITE', 'FULL', 'WRITE_ONLY'];

/** Display labels only: the wire values are READ, WRITE_ONLY, WRITE and FULL. */
const LEVEL_LABELS: Record<AccessLevel, string> = ACCESS_NAMES;

export function levelLabel(level: AccessLevel): string { return LEVEL_LABELS[level]; }

/** The option list behind every level control: the grant form's buttons and the row dropdown. */
export const LEVEL_OPTIONS = ACCESS_LEVELS.map(value => ({ value, label: LEVEL_LABELS[value] }));

const SEVERITY: Record<AccessLevel, TagSeverity> = { READ: 'info', WRITE_ONLY: 'secondary', WRITE: 'warn', FULL: 'danger' };

/** What the caller may do at one place. Wider than AccessLevel: a grant is never NONE. */
export type PlacePermission = AccessLevel | 'NONE';

/**
 * What each level allows, as the backend's FileOperation.allowedBy has it. NONE is
 * visible-but-nothing-permitted; not grantable. The levels are not a line (Read only and Upload only
 * share nothing), so they are compared by these sets, never by a rank.
 */
const ALLOWS: Record<PlacePermission, ReadonlySet<'list' | 'open' | 'add' | 'replace' | 'delete'>> = {
    NONE: new Set(),
    READ: new Set(['list', 'open']),
    WRITE_ONLY: new Set(['add']),
    WRITE: new Set(['list', 'open', 'add', 'replace']),
    FULL: new Set(['list', 'open', 'add', 'replace', 'delete']),
};

/** Whether `held` allows everything `wanted` does. */
export function levelCovers(held: PlacePermission, wanted: PlacePermission): boolean {
    return [...ALLOWS[wanted]].every(op => ALLOWS[held].has(op));
}

/** The smallest level that allows everything either does: Read only and Upload only make Read and write. */
export function strongerLevel(a: AccessLevel, b: AccessLevel): AccessLevel {
    return (['READ', 'WRITE_ONLY', 'WRITE', 'FULL'] as const).find(level => levelCovers(level, a) && levelCovers(level, b));
}

/** The largest level both allow: Read only and Upload only meet at NONE. */
function lower(a: PlacePermission, b: PlacePermission): PlacePermission {
    if (levelCovers(a, b)) { return b; }
    if (levelCovers(b, a)) { return a; }
    const both = (['FULL', 'WRITE', 'READ', 'WRITE_ONLY'] as const)
        .find(level => levelCovers(a, level) && levelCovers(b, level));
    return both ?? 'NONE';
}

// undefined is a connection nobody restricted: owned, or stored on the device.
// Unrestricted by construction, so it needs no branch of its own.
export function canWrite(level?: PlacePermission): boolean {
    return level === undefined || level === 'WRITE_ONLY' || level === 'WRITE' || level === 'FULL';
}

/** Whether the caller can add files here but not see what is already in it. */
export function writeOnly(level?: PlacePermission | null): boolean {
    return level === 'WRITE_ONLY';
}

/** Why an action that reads a place is greyed there, or '' when the level lets it read. */
export function readRefusal(level: PlacePermission | null | undefined, name = 'here'): string {
    return writeOnly(level) ? `You have ${accessPhrase(ACCESS_NAMES.WRITE_ONLY)} ${name === 'here' ? '' : 'to '}${name}` : '';
}

export function canDelete(level?: PlacePermission): boolean {
    return level === undefined || level === 'FULL';
}

export function accessSeverity(level: AccessLevel): TagSeverity { return SEVERITY[level]; }

/** How many per-scope badges the connections list shows before collapsing to "+N more". */
export const MAX_SCOPE_BADGES = 3;

/** How one site names the place a level applies to, so every site says it the same way. */
export interface DenyPlace {
    /** The place in the site's own words: 'invoices', 'this object', 'the selected items'. */
    name: string;
    /** What the caller may still do there: 'view' one object, 'browse' a folder or a batch. */
    verb?: 'browse' | 'view';
    /** What a browse-only level cannot change: 'it' for one named thing, 'anything' otherwise. */
    unchangeable?: 'it' | 'anything';
    /** Joins the place to "access". Empty for an adverbial name — 'to here' is not English. */
    preposition?: string;
    /** The rights this site gates on. A level withholding none of them has nothing to explain. */
    needs?: readonly ('write' | 'delete')[];
}

const ALL_RIGHTS = ['write', 'delete'] as const;

/**
 * Why a control at `place` is greyed, or '' when the level withholds nothing the site needs.
 *
 * Expressed in the gates' own predicates, which is what makes undefined — a connection nobody
 * restricted — explain nothing anywhere.
 */
export function denialReason(level: PlacePermission | null | undefined, place: DenyPlace): string {
    const held = level === null ? 'NONE' : level;
    const withheld = (place.needs ?? ALL_RIGHTS)
        .some(right => right === 'write' ? !canWrite(held) : !canDelete(held));
    if (!withheld) { return ''; }
    return held === 'NONE'
        ? `You can ${place.verb ?? 'browse'} ${place.name} but not change ${place.unchangeable ?? 'it'}`
        : `You have ${accessPhrase(levelLabel(held))} ${place.preposition ?? 'to '}${place.name}`;
}

/**
 * The level held at one item: its own if known, otherwise the connection maximum.
 *
 * `??` is deliberately NOT used. It treats null and undefined alike, and a null that leaked from a
 * missed decode site would then resolve to the connection maximum — which is the very bug this
 * change exists to fix. The signature admits the null it defends against, rather than relying on
 * `strict: false` to let the guard compile.
 */
export function permissionAt(item: PlacePermission | null | undefined,
                             connectionMax?: PlacePermission | null): PlacePermission | undefined {
    const level = item === undefined ? connectionMax : item;
    return level === null ? 'NONE' : level;
}

/**
 * The weakest level across a selection, so one read-only item gates the whole batch. Read only
 * beside Upload only is NONE: no right is held over both.
 *
 * A leaked null counts as NONE, for the same reason it does in `permissionAt`: it means a decode
 * site was missed, and must not silently drop out of the minimum.
 */
export function weakestPermission(levels: readonly (PlacePermission | null | undefined)[])
        : PlacePermission | undefined {
    let weakest: PlacePermission | undefined;
    for (const level of levels) {
        if (level === undefined) { continue; }
        const value: PlacePermission = level === null ? 'NONE' : level;
        weakest = weakest === undefined ? value : lower(weakest, value);
    }
    return weakest;
}

/**
 * The weakest level across a set of items, each resolved against the connection maximum first.
 *
 * The per-item permissionAt is not decoration: an item carrying no level of its own would
 * otherwise drop out of the minimum and let a stronger sibling answer for the whole batch.
 */
export function weakestPermissionAt(items: readonly { permission?: PlacePermission | null }[],
                                    connectionMax?: PlacePermission | null): PlacePermission | undefined {
    return weakestPermission(items.map(item => permissionAt(item?.permission, connectionMax)));
}

/** The history each level can hold, as the server clamps it: Upload only sees no files, so it has none. */
const HISTORY_BY_LEVEL: Record<AccessLevel, readonly HistoryAccess[]> = {
    READ: ['NONE', 'SEE'],
    WRITE_ONLY: ['NONE'],
    WRITE: ['NONE', 'SEE'],
    FULL: ['NONE', 'SEE', 'PURGE'],
};

/** From most to least, so a clamp steps down to the first one a level holds. */
const HISTORY_ORDER: readonly HistoryAccess[] = ['PURGE', 'SEE', 'NONE'];

/** What a purge lets the recipient do, shown under the choice while it is picked. */
export const HISTORY_PURGE_CONSEQUENCE =
    'They can delete old versions for good, which cannot be undone. Each delete shows in this connection’s Activity.';

/** Why Upload only offers no history. Greyed rather than hidden: another level would offer it. */
export const HISTORY_UPLOAD_ONLY_REASON = 'Upload only shows no files, so it has no history.';

/** Why a share someone added from a public link offers no history. */
export const HISTORY_PUBLIC_LINK_REASON = 'Added from a public link, so it has no history. Share the folder with them to give it.';

/** Read only cannot restore, so its SEE says only what it lets them do. */
export function historyLabel(level: AccessLevel, history: HistoryAccess): string {
    switch (history) {
        case 'SEE': return level === 'READ' ? 'See old versions' : 'See and restore old versions';
        case 'PURGE': return 'Also delete versions for good';
        default: return 'No history';
    }
}

/** What picking a choice means, under it in the open list; while the list is open it covers the line below. */
export const HISTORY_PURGE_OPTION_DETAIL = 'Cannot be undone. Each delete shows in Activity.';

/** The history choices a level offers, in the order the select shows them. */
export function historyOptions(level: AccessLevel): { value: HistoryAccess; label: string; detail?: string }[] {
    return HISTORY_BY_LEVEL[level].map(value => ({
        value,
        label: historyLabel(level, value),
        ...(value === 'PURGE' ? { detail: HISTORY_PURGE_OPTION_DETAIL } : {}),
    }));
}

/** The most of `history` that `level` holds: Full with PURGE lowered to Read and write keeps SEE. */
export function clampHistory(level: AccessLevel, history: HistoryAccess | null | undefined): HistoryAccess {
    const allowed = HISTORY_BY_LEVEL[level];
    const from = Math.max(0, HISTORY_ORDER.indexOf(history ?? 'NONE'));
    return HISTORY_ORDER.slice(from).find(step => allowed.includes(step)) ?? 'NONE';
}

/** A row's history lowered to a new level, or undefined for a row that names none (an older server). */
export function historyAtLevel(level: AccessLevel, history: HistoryAccess | undefined): HistoryAccess | undefined {
    return history === undefined ? undefined : clampHistory(level, history);
}

export interface HistoryBadge {
    label: string;
    severity: TagSeverity;
}

/** The badge a share row wears for its history, or null for none (or a backend that sends none). */
export function historyBadge(history: HistoryAccess | null | undefined): HistoryBadge | null {
    switch (history) {
        case 'SEE': return { label: 'History', severity: 'info' };
        case 'PURGE': return { label: 'History, delete for good', severity: 'danger' };
        default: return null;
    }
}

/** Whether a backend answer names history at all: an older server leaves the field out. */
export function carriesHistory(shares: readonly { history?: HistoryAccess }[] | null | undefined): boolean {
    return !!shares?.some(share => share?.history !== undefined);
}
