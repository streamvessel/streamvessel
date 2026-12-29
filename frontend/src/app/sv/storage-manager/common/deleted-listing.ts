import { ObjectVersion, VersionCursor } from '../service/dto/object-version';
import { ListPage } from '../service/dto/list-page';
import { S3Object } from '../service/dto/s3-object';

/** One page of a folder's history, listed with a delimiter: its entries and its sub-folders. */
export interface FolderHistoryPage {
    entries: readonly ObjectVersion[];
    folders: readonly string[];
    next?: VersionCursor;
}

/** A version cursor as a page token, which the views hand back without reading it. */
export function versionCursorToken(cursor: VersionCursor): string {
    return JSON.stringify(cursor.versionIdMarker ? [cursor.keyMarker, cursor.versionIdMarker] : [cursor.keyMarker]);
}

export function versionCursorOf(token: string | undefined): VersionCursor | undefined {
    if (!token) { return undefined; }
    const [keyMarker, versionIdMarker] = JSON.parse(token) as string[];
    return versionIdMarker ? { keyMarker, versionIdMarker } : { keyMarker };
}

/**
 * Show deleted's page of a folder: one row per key, from the key's latest entry. A key whose
 * latest entry is a delete marker is a deleted row, sized as its newest real version where this
 * page holds it, and with no size where it does not. Every key has exactly one latest entry, so a key whose versions run on from the
 * page before collapses onto the row that page already showed, and nothing is listed twice.
 */
export function deletedListingPage(bucket: string, page: FolderHistoryPage, foldersOnly = false): ListPage {
    const newestVersion = new Map<string, ObjectVersion>();
    for (const entry of page.entries) {
        if (!entry.deleteMarker && !newestVersion.has(entry.key)) {
            newestVersion.set(entry.key, entry);
        }
    }
    const files: S3Object[] = [];
    for (const entry of page.entries) {
        if (!entry.latest) { continue; }
        // What the caller may do at this file, where the server says, so each row's actions follow it.
        const access = {
            ...(entry.permission !== undefined ? { permission: entry.permission } : {}),
            ...(entry.history !== undefined ? { history: entry.history } : {}),
        };
        if (!entry.deleteMarker) {
            files.push({ bucket, key: entry.key, size: entry.size ?? 0, lastModified: entry.lastModified!, ...access });
            continue;
        }
        const before = newestVersion.get(entry.key);
        files.push({
            bucket, key: entry.key, ...access,
            // Its versions on a later page leave the size unknown, shown blank rather than as 0.
            ...(before?.size !== undefined ? { size: before.size } : {}),
            lastModified: (before?.lastModified ?? entry.lastModified)!, deleted: true,
        });
    }
    const folders: S3Object[] = page.folders.map(key => ({ bucket, key } as S3Object));
    const listed = [...files, ...folders];
    return {
        files: foldersOnly ? listed.filter(file => file.key.endsWith('/')) : listed,
        ...(page.next ? { nextContinuationToken: versionCursorToken(page.next) } : {}),
    };
}
