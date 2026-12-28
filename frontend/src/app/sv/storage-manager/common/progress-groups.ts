export type ProgressGroupKey = 'failed' | 'inProgress' | 'queued' | 'skipped' | 'uploaded';

/** What grouping needs from a row. Display fields live on the concrete types. */
export interface GroupableItem {
    batchId: string;
    started: boolean;
    complete: boolean;
    failed: boolean;
    /** Settled without being written: the destination held it and the user chose Skip. */
    skipped?: boolean;
    /** Unique within a batch. Row identity for trackBy. */
    identity: string;
}

export interface GroupableFolder<T extends GroupableItem> {
    batchId: string;
    children: T[];
    pending: boolean;
    hasFailures: boolean;
    /** Unique within a batch. */
    identity: string;
}

export interface ProgressRow<F, D> {
    /** Stable identity for trackBy, unique across files and folders. */
    id: string;
    file?: F;
    folder?: D;
    /** Folder members, failed-first. Empty for a loose file. */
    children: F[];
}

export interface ProgressGroup<F, D> {
    key: ProgressGroupKey;
    label: string;
    /** Display structure: a folder is one row, wherever its aggregate state files it. */
    rows: ProgressRow<F, D>[];
    /** Files in this state, counted one by one. Not rows.length -- see groupRows(). */
    count: number;
}

/** Keys reach the DOM as testids and SCSS classes ('group-uploaded'); only labels vary. */
const ORDER: { key: ProgressGroupKey, label?: string }[] = [
    { key: 'failed', label: 'Failed' },
    { key: 'inProgress', label: 'In progress' },
    { key: 'queued', label: 'Queued' },
    // Its own group, so Done counts what was written and agrees with the panel's count line.
    { key: 'skipped', label: 'Skipped' },
    { key: 'uploaded' },
];

function keyForFile(file: GroupableItem): ProgressGroupKey {
    if (file.failed) return 'failed';
    if (file.complete) return file.skipped ? 'skipped' : 'uploaded';
    return file.started ? 'inProgress' : 'queued';
}

function keyForFolder(folder: GroupableFolder<GroupableItem>): ProgressGroupKey {
    if (folder.pending) {
        return folder.children.some(child => keyForFile(child) === 'inProgress')
            ? 'inProgress'
            : 'queued';
    }
    if (folder.hasFailures) {
        return 'failed';
    }
    // Every object was left alone: nothing was written, so it is no more "done" than a skipped file.
    return folder.children.length && folder.children.every(child => child.skipped) ? 'skipped' : 'uploaded';
}

/** Failures first, so a bad file in a 90-file folder is visible without scrolling. */
function failedFirst<F extends GroupableItem>(children: F[]): F[] {
    return [...children].sort((a, b) => Number(b.failed) - Number(a.failed));
}

/**
 * `rows` is display structure: a folder is ONE row, filed by its aggregate state.
 * `count` tallies every file by its OWN state, so group counts always sum to
 * overallProgress().total. A rowless group with a non-zero count is still
 * returned -- dropping it would lose its files from the totals.
 */
export function groupRows<F extends GroupableItem, D extends GroupableFolder<F>>(
    files: F[],
    directories: D[],
    terminalLabel = 'Uploaded',
): ProgressGroup<F, D>[] {
    const buckets = new Map<ProgressGroupKey, ProgressRow<F, D>[]>(ORDER.map(g => [g.key, []]));
    const counts = new Map<ProgressGroupKey, number>(ORDER.map(g => [g.key, 0]));
    const countFile = (file: F) => {
        const key = keyForFile(file);
        counts.set(key, counts.get(key) + 1);
    };
    files.forEach(file => {
        buckets.get(keyForFile(file)).push({
            id: `file:${file.batchId}:${file.identity}`, file, children: [],
        });
        countFile(file);
    });
    directories.forEach(folder => {
        buckets.get(keyForFolder(folder)).push({
            id: `dir:${folder.batchId}:${folder.identity}`, folder,
            children: failedFirst(folder.children),
        });
        folder.children.forEach(countFile);
    });
    return ORDER
        .map(({ key, label }) => ({
            key,
            label: label ?? terminalLabel,
            rows: buckets.get(key),
            count: counts.get(key),
        }))
        .filter(group => group.rows.length > 0 || group.count > 0);
}
