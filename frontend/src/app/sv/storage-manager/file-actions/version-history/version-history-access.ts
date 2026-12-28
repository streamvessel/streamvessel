import { ConnectionScope } from '../../common/connection-scope';
import { DEFAULT_CONNECTOR } from '../../connectors/connector-id';
import { BucketVersioningFacts } from '../../service/dto/object-version';
import { BucketVersioningStore, historyMayExist } from '../../service/bucket-versioning-store.service';
import { map, Observable, of, switchMap } from 'rxjs';

/**
 * Whether this connection's files have a Version history here: an S3 connection the user owns,
 * since the server refuses every version operation to anyone else. Not inside a version's own
 * read-only view.
 */
export function historyOffered(scope: ConnectionScope | null | undefined): boolean {
    return !!scope
        && (scope.connector ?? DEFAULT_CONNECTOR) === DEFAULT_CONNECTOR
        && !!scope.ownsConnection
        && !scope.version;
}

/**
 * Whether the storage path can bring a deleted file back: it lists and restores deleted files (a
 * backend older than them does not), and the bucket has no MFA delete, since removing a delete
 * marker then needs a code the app cannot send.
 */
export function undeleteOffered(facts: BucketVersioningFacts | null | undefined): boolean {
    return !!facts?.deletedFiles && facts.mfaDelete !== true;
}

/** Whether Show deleted is offered: history is, the bucket keeps or kept versions, and deleted files can come back. */
export function showDeletedOffered(scope: ConnectionScope | null | undefined,
                                   facts: BucketVersioningFacts | null | undefined): boolean {
    return historyOffered(scope) && undeleteOffered(facts) && historyMayExist(facts!.status);
}

/** `showDeletedOffered` for each scope a pane moves to, as its bucket's facts arrive. No store, never offered. */
export function watchShowDeletedOffered(scopes: Observable<ConnectionScope | null>,
                                        versioning: BucketVersioningStore | null | undefined): Observable<boolean> {
    return scopes.pipe(switchMap(scope => scope?.rootId && versioning
        ? versioning.watchFacts(scope).pipe(map(facts => showDeletedOffered(scope, facts))) : of(false)));
}

/** Whether Version history offers Delete version: the same storage path, and no MFA delete, which needs a code the app cannot send. */
export function deleteVersionOffered(facts: BucketVersioningFacts | null | undefined): boolean {
    return !!facts?.deletedFiles && facts.mfaDelete !== true;
}

/**
 * What a delete says on a bucket that keeps versions, for a caller who can see them: that the
 * files can come back from Show deleted, for as long as the bucket's rule keeps them. Null where
 * a delete is for good (not versioned, suspended, no history here), and the wording stays as it was.
 */
export function restorableNote(scope: ConnectionScope | null | undefined,
                               facts: BucketVersioningFacts | null | undefined): string | null {
    if (!showDeletedOffered(scope, facts) || facts!.status !== 'ON') { return null; }
    return facts!.oldVersionExpiry === 'EXPIRES'
        ? 'Deleted files can be restored from Show deleted until the bucket\'s rule removes them.'
        : 'Deleted files can be restored from Show deleted.';
}
