import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { ConnectionScope, storageRef } from '../../common/connection-scope';
import { ExplorerChange } from '../../common/explorer-change';
import { ExplorerItem, parentOf } from '../../common/explorer-item';

/**
 * What the text editor changed, for `ActionsService.changes$`. Given the row the file was opened
 * from, a save publishes it with its new size and date, so views need no listing; without one,
 * the folder lists again.
 */
@Injectable({ providedIn: 'root' })
export class TextEditorChanges {
    private readonly subject = new Subject<ExplorerChange>();
    readonly changes$: Observable<ExplorerChange> = this.subject.asObservable();

    /** `parentId` is the listing's own when the viewer had a row; an S3 key's prefix otherwise. */
    saved(scope: ConnectionScope, key: string, parentId?: string, row?: ExplorerItem): void {
        this.subject.next({
            storage: storageRef(scope), parentId: parentId ?? parentOf(key), entryIsFolder: false,
            ...(row ? { entry: { row } } : {}),
        });
    }
}
