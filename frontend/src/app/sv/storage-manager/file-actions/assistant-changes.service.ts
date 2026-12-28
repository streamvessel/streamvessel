import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { scopedStorageKey, storageRef } from '../common/connection-scope';
import { ExplorerChange, FoldersLeft } from '../common/explorer-change';
import { parentOf } from '../common/explorer-item';
import { ExplorerPane } from '../service/explorer-panes.service';

/** A place the assistant's tool wrote to, as its arguments name it. */
export interface AssistantWrite {
    connectionId: string;
    bucket: string;
    /** An object key, or a folder prefix ending in '/'. */
    key: string;
    /** Taken away from there (deleted, or moved out). */
    removed?: boolean;
}

/**
 * What the assistant changed on the server, for `ActionsService.changes$` and `foldersLeft$`.
 * Its tools report no rows, so each place's folder lists again. Stamped with an open pane's own
 * storage, which carries a scoped connection's root that the tool's arguments do not; the panes
 * come from the caller, since `ExplorerPanesService` lives in SvModule's injector, not the root.
 */
@Injectable({ providedIn: 'root' })
export class AssistantChanges {
    private readonly changesSubject = new Subject<ExplorerChange>();
    private readonly foldersLeftSubject = new Subject<FoldersLeft>();
    readonly changes$: Observable<ExplorerChange> = this.changesSubject.asObservable();
    readonly foldersLeft$: Observable<FoldersLeft> = this.foldersLeftSubject.asObservable();

    /** One change per folder, however many of the tool's keys lie in it (a `delete_objects` names hundreds). */
    wrote(writes: AssistantWrite[], panes: readonly ExplorerPane[]): void {
        const seen = new Set<string>();
        for (const pane of panes) {
            const sd = pane.storageDescriptor;
            const storage = sd && storageRef(sd);
            if (!storage || seen.has(scopedStorageKey(storage))) continue;
            seen.add(scopedStorageKey(storage));
            const here = writes.filter(write => write.connectionId === sd.connectionId && write.bucket === sd.rootId);
            const changes = new Map<string, ExplorerChange>();
            const change = (parentId: string, entryIsFolder: boolean) =>
                changes.set(`${parentId}|${entryIsFolder}`, { storage, parentId, entryIsFolder });
            for (const write of here) {
                const folder = write.key.endsWith('/') || !write.key;
                change(parentOf(write.key), folder);
                // A folder written into changes inside too, where a pane may be showing it.
                if (folder && write.key && !write.removed) change(write.key, false);
            }
            changes.forEach(next => this.changesSubject.next(next));
            const left = new Set(here.filter(write => write.removed).map(write => write.key.endsWith('/') ? write.key : parentOf(write.key)));
            if (left.size) this.foldersLeftSubject.next({ storage, folderIds: [...left] });
        }
    }
}
