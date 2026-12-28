import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';

export interface BucketListChange {
    connectionId: string;
    /** The bucket created. */
    name: string;
    source?: unknown;
}

/**
 * Says a connection's list of buckets changed under the selectors already showing it. Every
 * other change event is keyed by a bucket (`StorageRef.rootId`); a new bucket belongs to none,
 * so it gets a signal of its own, named by connection.
 */
@Injectable({ providedIn: 'root' })
export class BucketListChanges {

    private readonly changes = new Subject<BucketListChange>();

    readonly changes$: Observable<BucketListChange> = this.changes.asObservable();

    /** `source` is whoever made the change and already shows it; it is not told again. */
    notify(connectionId: string, name: string, source?: unknown): void {
        this.changes.next({ connectionId, name, source });
    }
}
