import { Injectable } from '@angular/core';
import { BehaviorSubject, distinctUntilChanged, Observable } from 'rxjs';
import { ConnectionScope } from '../common/connection-scope';
import { ExplorerItem } from '../common/explorer-item';

@Injectable()
export class ExplorerNavStateService {

    private readonly storageDescriptorSubject = new BehaviorSubject<ConnectionScope | null>(null);
    private readonly prefixSubject = new BehaviorSubject<string>('');
    private readonly selectionSubject = new BehaviorSubject<ExplorerItem[]>([]);
    private readonly showDeletedSubject = new BehaviorSubject<boolean>(false);

    readonly storageDescriptor$: Observable<ConnectionScope | null> = this.storageDescriptorSubject.asObservable();
    readonly prefix$: Observable<string> = this.prefixSubject.asObservable();
    readonly selection$: Observable<ExplorerItem[]> = this.selectionSubject.asObservable();
    /**
     * Show deleted, this pane's alone: kept here, never in the URL or the stored workspace, and off
     * again whenever the pane moves to another bucket.
     */
    readonly showDeleted$: Observable<boolean> = this.showDeletedSubject.pipe(distinctUntilChanged());

    get storageDescriptor(): ConnectionScope | null { return this.storageDescriptorSubject.value; }
    get prefix(): string { return this.prefixSubject.value; }
    get selection(): ExplorerItem[] { return this.selectionSubject.value; }
    get showDeleted(): boolean { return this.showDeletedSubject.value; }

    setStorageDescriptor(sd: ConnectionScope | null): void {
        const prev = this.storageDescriptorSubject.value;
        const bucketChanged = !prev || !sd || prev.connectionId !== sd.connectionId || prev.rootId !== sd.rootId;
        if (bucketChanged) {
            this.prefixSubject.next('');
            this.selectionSubject.next([]);
            this.showDeletedSubject.next(false);
        }
        this.storageDescriptorSubject.next(sd);
    }

    setPrefix(prefix: string): void {
        this.prefixSubject.next(prefix);
        this.selectionSubject.next([]);
    }

    setShowDeleted(on: boolean): void {
        this.selectionSubject.next([]);
        this.showDeletedSubject.next(on);
    }

    setSelection(rows: ExplorerItem[]): void {
        this.selectionSubject.next(rows ?? []);
    }
}
