import type { PlacePermission } from '../../common/access-level';
import type { HistoryAccess } from '../../common/history-access';

/**
 * A bucket's versioning as the server's `GET /api/s3/connections/{id}/versioning` answers it.
 * `NEVER_ON` and `SUSPENDED` differ: a bucket that was ever versioned keeps its old versions.
 * `NOT_REPORTED` is Azure's: it tells no one whether an account keeps versions, only a file's history does.
 */
export type BucketVersioningStatus = 'ON' | 'SUSPENDED' | 'NEVER_ON' | 'NOT_SUPPORTED' | 'NOT_REPORTED';

/**
 * One version of one file, by its storage key and the storage's version id. A version travels as this, beside
 * the item's id, never inside it.
 */
export interface VersionRef {
    key: string;
    /** The literal `'null'` for a file written while the bucket was not versioning. */
    versionId: string;
}

/** The version id S3 gives a file written while the bucket was not versioning. Azure gives none: it is called this here. */
export const NULL_VERSION_ID = 'null';

/** One entry in a file's history: a version, or a deletion (a delete marker, which has no content). */
export interface ObjectVersion {
    key: string;
    versionId: string;
    /** What the file shows now. A latest deletion means the file is deleted. */
    latest: boolean;
    deleteMarker: boolean;
    size?: number;
    /** ISO time. */
    lastModified?: string;
    etag?: string;
    storageClass?: string;
    /** The caller's level at the key, stamped by a backend that shares history; 'NONE' where they may only see it. */
    permission?: PlacePermission;
    /** What the caller may do with the key's history, stamped by a backend that shares it. */
    history?: HistoryAccess;
}

/** Where the next page of a history starts; both markers come from the page before. */
export interface VersionCursor {
    keyMarker: string;
    versionIdMarker?: string;
}

/** One page of a history, newest first. No `next` on the last page. */
export interface ObjectVersionPage {
    versions: ObjectVersion[];
    next?: VersionCursor;
}

/** What a restore wrote: the new current version, a copy of `restoredFromVersionId`. */
export interface RestoredVersion {
    key: string;
    /** Absent where the storage named none. */
    versionId?: string;
    etag?: string;
    size?: number;
    lastModified?: string;
    restoredFromVersionId: string;
    /**
     * The version that was current before, which restoring undoes; absent when the file was deleted.
     * The literal `'null'` means the bucket is suspended and the restore replaced it and kept no copy.
     */
    replacedVersionId?: string;
}

/** What the caller saw as current, so a restore over a file changed since is refused (412). */
export interface ExpectedCurrent {
    versionId?: string;
    etag?: string;
}

/** Whether this entry is the file as it is now: the latest one, unless the file is deleted. */
export function isCurrent(version: ObjectVersion): boolean {
    return version.latest && !version.deleteMarker;
}

/** The version that was current when a list was read: what a restore pins to. */
export function currentOf(versions: readonly ObjectVersion[]): ObjectVersion | undefined {
    return versions.find(isCurrent);
}

/** Archive classes, and Azure's Archive tier, cannot be read or copied until restored, which this app never offers. */
const ARCHIVED_CLASSES = new Set(['GLACIER', 'DEEP_ARCHIVE', 'Archive']);

export function isArchivedClass(storageClass: string | undefined): boolean {
    return !!storageClass && ARCHIVED_CLASSES.has(storageClass);
}

/** Whether a bucket's old versions expire, as the server reads its lifecycle rules. */
export type OldVersionExpiry = 'EXPIRES' | 'KEPT_UNTIL_DELETED' | 'NOT_SUPPORTED' | 'FAILED' | 'UNCHANGED';

/**
 * A bucket's versioning with what the owner may do about it, as the server's
 * `GET /api/s3/connections/{id}/versioning` answers the owner. Unknown facts are absent.
 */
export interface BucketVersioningFacts {
    status: BucketVersioningStatus;
    /** Whether Turn on and Suspend are offered: decided by the backend, never worked out here. */
    canChange: boolean;
    /** Versioning the provider runs itself (B2, a provider's own console), which this app does not change. */
    managedByProvider?: boolean;
    mfaDelete?: boolean;
    objectLock?: boolean;
    oldVersionExpiry?: OldVersionExpiry;
    expireOldVersionsAfterDays?: number;
    /**
     * Whether this storage lists, restores and permanently deletes deleted files and versions. False
     * on a backend older than them, which answers the status alone: Show deleted and Delete
     * version are then left out.
     */
    deletedFiles: boolean;
}

/** What to undelete: some files, or one page of a folder from `keyMarker` on. */
export type UndeleteRequest = { keys: string[] } | { prefix: string; keyMarker?: string };

/** What undeleting asked for came to, per file. `nextKeyMarker` continues a folder. */
export interface UndeleteResult {
    restored: string[];
    /** Only deletions, no earlier version to bring back. */
    nothingToRestore: string[];
    /** Not deleted: already back, or never deleted. */
    notDeleted: string[];
    /** Azure: the newest version is in the Archive tier, which cannot be copied back. */
    archived?: string[];
    nextKeyMarker?: string;
}
