import { ConnectionScope, sameScopedStorage } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';

/**
 * One side of a comparison: a file, where it lives, and the row it was chosen from. The row's id is
 * the address every connector call takes; it also carries what the card shows (name, size, date)
 * and what `viewAs` decides on.
 */
export interface CompareSide {
    scope: ConnectionScope;
    item: ExplorerItem;
    /**
     * An older version of the file, as Version history's Compare with current sets it. Its scope
     * carries the same version (`ConnectionScope.version`), which is what reads it; the reader
     * refuses a side whose scope does not.
     */
    versionId?: string;
    /** Said beside the name, where the name alone does not tell the sides apart: a version's date, "current". */
    label?: string;
}

/** The two files of a comparison, as they are shown: `left` is the older, `right` the newer. */
export interface ComparePair {
    left: CompareSide;
    right: CompareSide;
}

export function compareSide(scope: ConnectionScope, item: ExplorerItem): CompareSide {
    return { scope, item };
}

/** Whether two sides name the same file: the same storage and scope, and the same id. */
export function sameFile(a: CompareSide, b: CompareSide): boolean {
    return a.item.id === b.item.id && sameScopedStorage(a.scope, b.scope) && (a.scope.connector ?? 's3') === (b.scope.connector ?? 's3')
        && a.versionId === b.versionId;
}

function modified(side: CompareSide): number | undefined {
    const time = side.item.lastModified ? Date.parse(side.item.lastModified) : NaN;
    return Number.isNaN(time) ? undefined : time;
}

/**
 * Two files selected together: the older by modified date goes left, so the diff reads as what
 * changed since. Where either date is missing, the row the menu opened on goes right (`opened`),
 * as "compare this with the other one" reads. Equal dates keep the order on screen.
 */
export function pairSelected(a: CompareSide, b: CompareSide, opened?: CompareSide): ComparePair {
    const timeA = modified(a);
    const timeB = modified(b);
    if (timeA === undefined || timeB === undefined) {
        if (opened && sameFile(opened, a)) { return { left: b, right: a }; }
        return { left: a, right: b };
    }
    return timeB < timeA ? { left: b, right: a } : { left: a, right: b };
}

export function swapped(pair: ComparePair): ComparePair {
    return { left: pair.right, right: pair.left };
}
