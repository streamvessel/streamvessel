import { Injectable } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { StorageRef } from '../common/connection-scope';

function keyOf(ref: StorageRef, uploadId: string): string {
    return `${ref.connectionId}/${ref.rootId}/${uploadId}`;
}

/**
 * The multipart uploads THIS app instance has open right now. Written only by
 * MultipartPipelineService; read by the Maintenance page so it never offers to abort a transfer
 * of its own. Knows nothing about other tabs, other devices or agents: that is what the
 * "started recently" chip is for.
 */
@Injectable({ providedIn: 'root' })
export class InFlightUploadsService {
    private readonly ids = new Set<string>();
    private readonly changed = new Subject<void>();
    readonly changes$: Observable<void> = this.changed.asObservable();

    add(ref: StorageRef, uploadId: string): void {
        this.ids.add(keyOf(ref, uploadId));
        this.changed.next();
    }

    remove(ref: StorageRef, uploadId: string): void {
        if (this.ids.delete(keyOf(ref, uploadId))) {
            this.changed.next();
        }
    }

    has(ref: StorageRef, uploadId: string): boolean {
        return this.ids.has(keyOf(ref, uploadId));
    }
}
