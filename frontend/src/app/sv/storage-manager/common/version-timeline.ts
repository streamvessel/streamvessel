import { ObjectVersion, ObjectVersionPage, VersionCursor } from '../service/dto/object-version';

/** Within one key: the latest entry first, then newest first, a deletion above a version in one second. */
function timelineOrder(a: ObjectVersion, b: ObjectVersion): number {
    if (a.latest !== b.latest) { return a.latest ? -1 : 1; }
    const second = (entry: ObjectVersion) => entry.lastModified ? Math.floor(Date.parse(entry.lastModified) / 1000) : -Infinity;
    const bySecond = second(b) - second(a);
    if (bySecond !== 0) { return bySecond; }
    if (a.deleteMarker !== b.deleteMarker) { return a.deleteMarker ? -1 : 1; }
    return 0;
}

/**
 * Versions and deletions, which both SDKs hand back as two lists dated to the second, merged into
 * one key's timeline, the way the server's gateway merges them (`ObjectVersionPage#timeline`): what the
 * file shows now first, then newest first. Ties keep the order the storage listed them in.
 */
export function keyTimeline(key: string, versions: readonly ObjectVersion[],
                            deletions: readonly ObjectVersion[]): ObjectVersion[] {
    return [...versions, ...deletions].filter(entry => entry.key === key).sort(timelineOrder);
}

/**
 * One page of `key`'s history from a listing by `Prefix=key`, which also lists `a.txt.bak` for
 * `a.txt`. Such a key sorts after `key`, so meeting one, or a next page that starts at one, means
 * the history is complete.
 */
export function keyHistoryPage(key: string, versions: readonly ObjectVersion[], deletions: readonly ObjectVersion[],
                               next: VersionCursor | undefined): ObjectVersionPage {
    const passedTheKey = [...versions, ...deletions].some(entry => entry.key !== key)
        || (!!next && next.keyMarker !== key);
    return { versions: keyTimeline(key, versions, deletions), ...(next && !passedTheKey ? { next } : {}) };
}
