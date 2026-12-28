import { Injectable } from '@angular/core';
import { NEVER, Observable, of } from 'rxjs';
import { UpdateChannel, UpdateState } from '../update-channel';

@Injectable()
export class WebUpdateChannel extends UpdateChannel {
    isAvailable(): boolean {
        return false;
    }

    getStoredUpdate(): Observable<UpdateState | null> {
        return of(null);
    }

    storageChanges$(): Observable<UpdateState | null> {
        return NEVER;
    }

    requestUpdateCheck(): void {
    }

    async markReopenAfterUpdate(_url: string): Promise<void> {
    }

    consumePostUpdateToast(_ttlMs: number): Observable<{ version: string } | null> {
        return of(null);
    }
}
