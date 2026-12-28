import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { ConnectionScope, sameStorage, StorageRef } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';

export interface ClipboardContents {
    storageDescriptor: ConnectionScope;
    items: ExplorerItem[];
    action: 'copy' | 'move';
}

@Injectable()
export class ExplorerClipboardService {

    private readonly subject = new BehaviorSubject<ClipboardContents | null>(null);
    readonly contents$: Observable<ClipboardContents | null> = this.subject.asObservable();

    get contents(): ClipboardContents | null {
        return this.subject.value;
    }

    set(storageDescriptor: ConnectionScope, items: ExplorerItem[], action: 'copy' | 'move'): void {
        this.subject.next({ storageDescriptor, items: [...items], action });
    }

    clear(): void {
        this.subject.next(null);
    }

    forget(ref: StorageRef, id: string): void {
        const held = this.subject.value;
        if (!held || !sameStorage(held.storageDescriptor, ref)) {
            return;
        }
        const kept = held.items.filter(item =>
            item.id !== id && !(id.endsWith('/') && item.id.startsWith(id)));
        if (kept.length === held.items.length) {
            return;
        }
        if (kept.length) {
            this.set(held.storageDescriptor, kept, held.action);
        } else {
            this.clear();
        }
    }
}
