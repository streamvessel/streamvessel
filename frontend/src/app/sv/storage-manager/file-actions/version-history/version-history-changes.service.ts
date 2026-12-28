import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { ExplorerChange } from '../../common/explorer-change';
import { ConnectionScope, storageRef } from '../../common/connection-scope';
import { parentOf } from '../../common/explorer-item';

/** What a restore changed, for `ActionsService.changes$`: the file's folder lists again in every pane. */
@Injectable({ providedIn: 'root' })
export class VersionHistoryChanges {
    private readonly subject = new Subject<ExplorerChange>();
    readonly changes$: Observable<ExplorerChange> = this.subject.asObservable();

    restored(scope: ConnectionScope, key: string, parentId?: string): void {
        this.subject.next({ storage: storageRef(scope), parentId: parentId ?? parentOf(key), entryIsFolder: false });
    }
}
