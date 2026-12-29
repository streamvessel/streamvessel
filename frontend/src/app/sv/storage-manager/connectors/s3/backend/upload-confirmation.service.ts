import { Injectable } from '@angular/core';
import { ConnectionScope, scopedStorageKey } from '../../../common/connection-scope';
import { S3BackendService } from './s3-backend.service';

/** How long confirmations gather before they are sent, so a folder of small files costs a few calls. */
export const UPLOAD_CONFIRM_MS = 1000;

/** The most keys one confirmation carries (the server's `POST /object/uploaded`). */
export const UPLOAD_CONFIRMS_PER_REQUEST = 100;

interface Gathering {
    scope: ConnectionScope;
    keys: string[];
    timer: ReturnType<typeof setTimeout>;
}

/**
 * Tells the backend that single PUTs it marked `confirmUpload` succeeded: an Upload only person's
 * files, which the owner then sees in the people list at once. Keys gather per storage for
 * `UPLOAD_CONFIRM_MS` or up to `UPLOAD_CONFIRMS_PER_REQUEST`, and a failure is dropped: the owner's
 * next read finds the file anyway. Called from outside the Angular zone, so nothing here draws.
 */
@Injectable({ providedIn: 'root' })
export class UploadConfirmationService {

    private gathering = new Map<string, Gathering>();

    constructor(private s3Backend: S3BackendService) {}

    confirm(scope: ConnectionScope, key: string): void {
        const storage = scopedStorageKey(scope);
        let batch = this.gathering.get(storage);
        if (!batch) {
            batch = { scope, keys: [], timer: setTimeout(() => this.send(storage), UPLOAD_CONFIRM_MS) };
            this.gathering.set(storage, batch);
        }
        batch.keys.push(key);
        if (batch.keys.length >= UPLOAD_CONFIRMS_PER_REQUEST) {
            this.send(storage);
        }
    }

    private send(storage: string): void {
        const batch = this.gathering.get(storage);
        if (!batch) return;
        this.gathering.delete(storage);
        clearTimeout(batch.timer);
        this.s3Backend.confirmUploads(batch.scope, batch.keys).subscribe({ error: () => undefined });
    }
}
