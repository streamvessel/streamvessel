/** What the user chose for a name the destination already holds. */
export type ConflictChoice = 'replace' | 'skip' | 'keepBoth';

/**
 * What a batch writes, decided before any of it is sent. Keyed by the absolute destination key
 * the write would otherwise use; a key in neither map is written as planned, which is also what
 * Replace means.
 */
export interface WritePlan {
    /** Keys whose existing file stays: nothing is written there, and a move leaves its source. */
    readonly skip: ReadonlySet<string>;
    /** Keys written under another name instead ("Keep both"). */
    readonly renames: ReadonlyMap<string, string>;
    /**
     * Names for items of the batch that would land on the same key as an earlier item of it -- two
     * Drive files called `report.pdf`, or a selection that spans two folders -- by item id. Each
     * gets a numbered name, as Keep both would, so neither writes over the other.
     */
    readonly itemNames?: ReadonlyMap<string, string>;
    /**
     * Every name the destination folder held before the batch, where it could be listed. A move
     * offers Undo only for what landed on a name that was free: moving back a folder that merged
     * into one already there would take the files that were there with it, and a file that
     * replaced another cannot bring that one back.
     */
    readonly existing?: ReadonlySet<string>;
}

export const WRITE_EVERYTHING: WritePlan = Object.freeze({
    skip: new Set<string>(),
    renames: new Map<string, string>(),
});

/** The descriptor a transfer runs with: the plan, and the item's own name if the plan gives it one. */
export function withPlan<T extends { copyMoveItemsHandle: { sourceItem: { id: string } }; targetName?: string }>(
    descriptor: T, plan: WritePlan | undefined): T & { plan: WritePlan | undefined } {
    const targetName = plan?.itemNames?.get(descriptor.copyMoveItemsHandle.sourceItem.id) ?? descriptor.targetName;
    return { ...descriptor, plan, ...(targetName === undefined ? {} : { targetName }) };
}

/** The key to write `key` to under `plan`, or null to skip it. */
export function plannedKey(plan: WritePlan | undefined, key: string): string | null {
    if (!plan) {
        return key;
    }
    if (plan.skip.has(key)) {
        return null;
    }
    return plan.renames.get(key) ?? key;
}

/** A file the batch would write over: where, and what to call it in the prompt. */
export interface Conflict {
    /** The absolute destination key. */
    key: string;
    /** Relative to the folder the batch writes into: `a.txt`, or `photos/a.txt` inside a merged folder. */
    displayName: string;
    /** What Save as copy would call it, relative the same way: `a (1).txt`, `photos/a (1).txt`. */
    copyName?: string;
}
