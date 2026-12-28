import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { sameStorage, StorageRef, storageKey } from '../../common/connection-scope';
import { CutPaths } from '../../common/cut-paths';
import { ExplorerItem } from '../../common/explorer-item';
import { desktopApp } from '../../../../service/target';

interface Running {
    storage: StorageRef;
    folder: ExplorerItem;
    /** `folder.id` with its trailing slash. */
    prefix: string;
}

/** The folders whose delete is running; anything that would touch them is refused. */
@Injectable({ providedIn: 'root' })
export class FolderDeletions {

    private readonly running = new Map<string, Running>();
    private readonly changedSubject = new BehaviorSubject<void>(undefined);
    readonly changed$: Observable<void> = this.changedSubject.asObservable();

    private readonly warnBeforeLeaving = (event: BeforeUnloadEvent) => {
        event.preventDefault();
        // Some browsers still need a returnValue before they ask.
        event.returnValue = '';
    };

    start(storage: StorageRef, folder: ExplorerItem): void {
        // Electron cancels an unload held this way without a word: the window would refuse to close.
        if (this.running.size === 0 && !desktopApp()) {
            window.addEventListener('beforeunload', this.warnBeforeLeaving);
        }
        this.running.set(key(storage, folder.id), { storage, folder, prefix: asFolder(folder.id) });
        this.changedSubject.next();
    }

    end(storage: StorageRef, folder: ExplorerItem): void {
        if (!this.running.delete(key(storage, folder.id))) {
            return;
        }
        if (this.running.size === 0) {
            window.removeEventListener('beforeunload', this.warnBeforeLeaving);
        }
        this.changedSubject.next();
    }

    /** The folder being deleted that `id` is, sits in, or holds; null when there is none. What moves or goes asks this. */
    blocking(storage: StorageRef, id: string): ExplorerItem | null {
        return this.find(storage, prefix => id.startsWith(prefix) || (id.endsWith('/') && prefix.startsWith(id)));
    }

    /** The folder being deleted that `id` is or sits in. Where something lands asks this. */
    holding(storage: StorageRef, id: string): ExplorerItem | null {
        const target = asFolder(id);
        return this.find(storage, prefix => target.startsWith(prefix));
    }

    /** Why `ids` cannot be acted on, by `blocking`; null when nothing is in the way. */
    refusalFor(storage: StorageRef, ids: readonly string[]): string | null {
        for (const id of ids) {
            const folder = this.blocking(storage, id);
            if (folder) {
                return this.refusal(folder);
            }
        }
        return null;
    }

    /** Why nothing can be written at any of `keys`, by `holding`; null when nothing is in the way. */
    refusalInto(storage: StorageRef, ...keys: string[]): string | null {
        for (const target of keys) {
            const folder = this.holding(storage, target);
            if (folder) {
                return this.refusal(folder);
            }
        }
        return null;
    }

    refusal(folder: ExplorerItem): string {
        return `${folder.name} is being deleted. Try again once it has finished.`;
    }

    private find(storage: StorageRef, matches: (prefix: string) => boolean): ExplorerItem | null {
        for (const { storage: where, folder, prefix } of this.running.values()) {
            if (sameStorage(where, storage) && matches(prefix)) {
                return folder;
            }
        }
        return null;
    }

    /** What a view greys out: the folders being deleted in `storage`, and what is inside them. */
    pathsIn(storage: StorageRef | null | undefined): CutPaths {
        const folders = [...this.running.values()]
            .filter(({ storage: where }) => sameStorage(where, storage))
            .map(({ folder }) => folder);
        return folders.length ? new CutPaths(folders) : CutPaths.EMPTY;
    }
}

function asFolder(id: string): string {
    return id && !id.endsWith('/') ? `${id}/` : id;
}

function key(storage: StorageRef, id: string): string {
    return JSON.stringify([storageKey(storage), id]);
}
