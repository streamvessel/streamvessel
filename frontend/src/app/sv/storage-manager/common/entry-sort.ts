/**
 * The minimum a row must expose to be sorted by a file-listing column. Both
 * browsing views project onto this shape, so they cannot drift apart:
 * `ExplorerItem` satisfies it structurally, and the tree-table supplies
 * `nodeToSortable()`.
 */
export interface SortableEntry {
    name: string;
    isFolder: boolean;
    extension: string;
    size?: number;
    lastModified?: string;
    /** The position the connector wants this row in. Read by the default order only. */
    rank?: number;
}

export type SortableField = 'name' | 'extension' | 'size' | 'lastModified';

// Typed as the union rather than string[] so a typo or a forgotten member is a
// build error, not a column that silently stops sorting.
const SORTABLE_FIELDS: readonly SortableField[] = ['name', 'extension', 'size', 'lastModified'];

export function isSortableField(field: string): field is SortableField {
    return (SORTABLE_FIELDS as readonly string[]).includes(field);
}

// Where a row with no rank sorts: after every ranked one.
const UNRANKED = Number.MAX_SAFE_INTEGER;

/** Anything that is not a real number is no rank: absent, null, or NaN alike. */
function rankOf(entry: SortableEntry): number {
    return Number.isFinite(entry.rank) ? entry.rank : UNRANKED;
}

// String() guards a null/undefined name; localeCompare would throw on one.
const byName = (a: SortableEntry, b: SortableEntry): number =>
    String(a.name).localeCompare(String(b.name));

/**
 * Orders two dates, grouping missing ones (null/undefined/empty) at the end.
 * The missing-date rule is applied independently of `order` so undated rows stay
 * at the bottom in both directions — callers must NOT multiply the result by the
 * sort direction, or the sentinel would flip.
 */
const dateComparator = (
    date1: string | undefined | null,
    date2: string | undefined | null,
    order: number,
): number => {
    const hasDate1 = date1 !== null && date1 !== undefined && date1 !== '';
    const hasDate2 = date2 !== null && date2 !== undefined && date2 !== '';

    if (!hasDate1 && !hasDate2) {
        return 0;
    }
    if (!hasDate1) {
        return 1;
    }
    if (!hasDate2) {
        return -1;
    }

    // Compare chronologically (not lexicographically); only the comparison
    // between two real dates is affected by the sort direction.
    return order * (new Date(date1).getTime() - new Date(date2).getTime());
};

/**
 * The one sort rule, shared by the tree-table and the two-pane Explorer.
 *
 * Folders group on every column: they sort as though less than any file, so they
 * sit on top ascending and at the bottom descending. Inside the folder block the
 * order is name A-Z — except on the `name` column itself, where the whole
 * comparison reverses.
 */
export function compareEntries(
    field: string, a: SortableEntry, b: SortableEntry, order: number,
): number {
    // Rule 0. Both tables put a sortable directive on every header, including the
    // tree-table's blank `actions` column. Returning 0 keeps clicking it a no-op,
    // which is what the old switch did by falling through to null.
    if (!isSortableField(field)) {
        return 0;
    }
    // Rule 1. Folders before files. This is also the entire fix for the Type
    // column: folders never reach the extension comparison below.
    if (a.isFolder !== b.isFolder) {
        return order * (a.isFolder ? -1 : 1);
    }
    // Rule 2. Before rule 3, so the name column reverses folder names too.
    if (field === 'name') {
        return order * byName(a, b);
    }
    // Rule 3. Two folders on a non-name column: stable A-Z in both directions.
    if (a.isFolder) {
        return byName(a, b);
    }
    // Rule 4. Two files.
    let result = 0;
    switch (field) {
        case 'extension':
            result = order * String(a.extension).localeCompare(String(b.extension));
            break;
        case 'size':
            // ?? 0 keeps a size-less file from reintroducing the NaN comparator,
            // which would make the whole sort result unspecified rather than
            // merely wrong.
            result = order * ((a.size ?? 0) - (b.size ?? 0));
            break;
        case 'lastModified':
            // Direction is passed in rather than multiplied out, so undated files
            // stay last in both directions.
            result = dateComparator(a.lastModified, b.lastModified, order);
            break;
    }
    // Rule 5. Break ties by name, making this a total order. Without it, tied
    // rows keep whatever order the array already had — an order no view controls,
    // since each sorts its own freshly-fetched listing — so identical data could
    // render differently in each. Not multiplied by `order`, matching the folder
    // tiebreak.
    return result !== 0 ? result : byName(a, b);
}

/**
 * The order a listing is rendered in before the user picks a column. Rank decides
 * between two rows of the same kind; everything else is the name column of
 * `compareEntries` — folders above files (rule 1), then name A-Z (rule 2). A row with
 * no rank sorts after every ranked one, so a listing where nothing is ranked comes out
 * name-ascending, which is every S3 and Drive listing.
 */
export function defaultOrder(a: SortableEntry, b: SortableEntry): number {
    // Resolving both ranks to a real number first keeps 0 a rank, which a falsy test
    // would lose, and keeps the subtraction from ever producing NaN.
    const byRank = rankOf(a) - rankOf(b);
    if (a.isFolder === b.isFolder && byRank !== 0) {
        return byRank;
    }
    return compareEntries('name', a, b, 1);
}
