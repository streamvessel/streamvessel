import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { HistoryAccess, keepsHistory } from '../../common/history-access';
import { levelCovers, permissionAt } from '../../common/access-level';
import { ACCESS_NAMES, accessPhrase } from '../../../common/access-names';
import { BucketVersioningFacts } from '../../service/dto/object-version';
import { BucketVersioningStore, historyMayExist } from '../../service/bucket-versioning-store.service';
import { map, Observable, of, switchMap } from 'rxjs';

/** Why a recipient whose share holds no history here cannot open it: a grant could change that. */
export const HISTORY_NOT_SHARED = 'The owner has not shared this file\'s history with you';

/** Why a recipient may see a version but not delete it for good. */
export const PURGE_NOT_SHARED = 'Deleting a version for good needs the owner to allow it on your share';

/** An Azure account whose files are real folders and files keeps no versions at all. */
export const HIERARCHICAL_KEEPS_NO_HISTORY =
    'This storage account has a hierarchical namespace, and Azure keeps no old versions in one';

/** An S3 or Azure connection, outside a version's own read-only view: where history can exist at all. */
function historyConnector(scope: ConnectionScope | null | undefined): boolean {
    return !!scope && keepsHistory(scope.connector) && !scope.version;
}

/**
 * What the caller may do with history at `item`, or anywhere on the connection without one. The
 * owner holds everything. A recipient holds what their share gives, the row's own answer first
 * (the server stamps it on each listed file); absent everywhere, as from an older backend, is none.
 */
export function historyAt(scope: ConnectionScope | null | undefined, item?: Pick<ExplorerItem, 'history'>): HistoryAccess {
    if (!scope) { return 'NONE'; }
    if (scope.ownsConnection) { return 'PURGE'; }
    return item?.history ?? scope.history ?? 'NONE';
}

/**
 * Whether this connection's files have a Version history here: an S3 or Azure connection the user
 * owns, or one shared with them whose share holds history somewhere. Not inside a version's own
 * read-only view. The server refuses every version operation where the caller holds no history.
 */
export function historyOffered(scope: ConnectionScope | null | undefined): boolean {
    return historyConnector(scope) && historyAt(scope) !== 'NONE';
}

/**
 * Why Version history is greyed at `item`, or '' where it is offered or is no one's to grant:
 * a recipient of an account connection whose share holds no history there.
 */
export function historyRefusal(scope: ConnectionScope | null | undefined, item?: Pick<ExplorerItem, 'history'>): string {
    if (!historyConnector(scope) || scope.ownsConnection || !scope.accountConnection) { return ''; }
    return historyAt(scope, item) === 'NONE' ? HISTORY_NOT_SHARED : '';
}

/**
 * Why restoring a version of `item`, or undoing its deletion, is refused, or '' where it is not:
 * both write over the file, so they need history and Read and write there.
 */
export function restoreRefusal(scope: ConnectionScope | null | undefined,
                               item: Pick<ExplorerItem, 'history' | 'permission'>): string {
    if (historyAt(scope, item) === 'NONE') { return HISTORY_NOT_SHARED; }
    const level = permissionAt(item.permission, scope?.permission);
    return level === undefined || levelCovers(level, 'WRITE') ? '' : `Restoring needs ${accessPhrase(ACCESS_NAMES.WRITE)}`;
}

/** Why Delete version is refused at `item`, or '' where the caller may delete a version for good. */
export function purgeRefusal(scope: ConnectionScope | null | undefined, item: Pick<ExplorerItem, 'history'>): string {
    return historyAt(scope, item) === 'PURGE' ? '' : PURGE_NOT_SHARED;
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
 * Azure does not say whether it keeps versions, so there it is an "if".
 */
export function restorableNote(scope: ConnectionScope | null | undefined,
                               facts: BucketVersioningFacts | null | undefined): string | null {
    if (!showDeletedOffered(scope, facts)) { return null; }
    if (facts!.status === 'NOT_REPORTED') { return 'If this storage account keeps versions, deleted files can be restored from Show deleted.'; }
    if (facts!.status !== 'ON') { return null; }
    return facts!.oldVersionExpiry === 'EXPIRES'
        ? 'Deleted files can be restored from Show deleted until the bucket\'s rule removes them.'
        : 'Deleted files can be restored from Show deleted.';
}
