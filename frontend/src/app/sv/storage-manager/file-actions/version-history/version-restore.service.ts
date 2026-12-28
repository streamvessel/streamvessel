import { Injectable } from '@angular/core';
import { Observable, tap, throwError } from 'rxjs';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { ExpectedCurrent, ObjectVersion, RestoredVersion } from '../../service/dto/object-version';
import { VersionHistoryChanges } from './version-history-changes.service';

/** Restoring a version and undoing it; every pane on the file's folder hears of each. */
@Injectable({ providedIn: 'root' })
export class VersionRestoreService {

    constructor(private connectors: ConnectorRegistry, private changes: VersionHistoryChanges) {
    }

    /**
     * Copies `version` on top, pinned to `latest`, the entry on top of the history as the dialog
     * showed it: a file saved since fails with `WriteConflict` and nothing is written. For a deleted
     * file that entry is its delete marker, so a file made again since is not overwritten either.
     */
    restore(scope: ConnectionScope, item: ExplorerItem, version: ObjectVersion,
            latest: ObjectVersion | undefined): Observable<RestoredVersion> {
        const expected = !latest ? undefined
            : latest.deleteMarker ? { versionId: latest.versionId }
            : { versionId: latest.versionId, etag: latest.etag };
        return this.copyOnTop(scope, item, version.versionId, expected);
    }

    /**
     * Undoes a restore by restoring the version it replaced, pinned to the version the restore made.
     * That adds a version too.
     */
    undo(scope: ConnectionScope, item: ExplorerItem, restored: RestoredVersion): Observable<RestoredVersion> {
        if (!restored.replacedVersionId) {
            return throwError(() => new Error('This restore cannot be undone'));
        }
        return this.copyOnTop(scope, item, restored.replacedVersionId,
            restored.versionId ? { versionId: restored.versionId, etag: restored.etag } : undefined);
    }

    /** Undo deletion: removes the deletions above the file's newest version, so it is back as it was. */
    undelete(scope: ConnectionScope, item: ExplorerItem): Observable<unknown> {
        const connector = this.connectors.for(scope);
        if (!connector.restore) {
            return throwError(() => new Error('This storage cannot bring a deleted file back'));
        }
        return connector.restore(scope, item.id).pipe(tap(() => this.changes.restored(scope, item.id, item.parentId)));
    }

    /** Delete version: one older version gone for good. */
    purge(scope: ConnectionScope, item: ExplorerItem, version: ObjectVersion): Observable<void> {
        const connector = this.connectors.for(scope);
        if (!connector.deleteVersion) {
            return throwError(() => new Error('This storage cannot delete a version'));
        }
        return connector.deleteVersion(scope, { key: item.id, versionId: version.versionId }).pipe(
            tap(() => this.changes.restored(scope, item.id, item.parentId)));
    }

    private copyOnTop(scope: ConnectionScope, item: ExplorerItem, versionId: string,
                      expected: ExpectedCurrent | undefined): Observable<RestoredVersion> {
        const connector = this.connectors.for(scope);
        if (!connector.restoreVersion) {
            return throwError(() => new Error('This storage cannot restore a version'));
        }
        return connector.restoreVersion(scope, { key: item.id, versionId }, expected).pipe(
            tap(() => this.changes.restored(scope, item.id, item.parentId)));
    }
}
