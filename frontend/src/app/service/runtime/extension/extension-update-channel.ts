import { Injectable } from '@angular/core';
import { NEVER, Observable, defer, of } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { KeyValueStorage } from '../key-value-storage';
import { UpdateChannel, UpdateState } from '../update-channel';
import { chromeExtension } from '../../target';

const UPDATE_STORAGE_KEY = 'extensionUpdate';
const REOPEN_STORAGE_KEY = 'reopenAfterUpdate';
const TOAST_STORAGE_KEY = 'updateAppliedToast';

@Injectable()
export class ExtensionUpdateChannel extends UpdateChannel {
    constructor(private storage: KeyValueStorage) {
        super();
    }

    isAvailable(): boolean {
        return chromeExtension()
            && !!chrome.runtime
            && !!chrome.storage;
    }

    getStoredUpdate(): Observable<UpdateState | null> {
        if (!this.isAvailable()) return of(null);
        // A failed read is no update, as the callback form it replaced reported it.
        return defer(async () => toState(await this.storage.get(UPDATE_STORAGE_KEY).catch(() => undefined)));
    }

    storageChanges$(): Observable<UpdateState | null> {
        if (!this.isAvailable()) return NEVER;
        return this.storage.onChangedWithPrefix(UPDATE_STORAGE_KEY).pipe(
            filter(change => change.key === UPDATE_STORAGE_KEY),
            map(change => toState(change.value)),
        );
    }

    requestUpdateCheck(): void {
        if (!this.isAvailable()) return;
        try {
            // Use the callback form (Chrome 25+) rather than the Promise form
            // (Chrome 109+) so this works on the full MV3 floor (Chrome 88+).
            // Defense in depth: onUpdateAvailable can miss in MV3 (idle SW,
            // CDN propagation lag). When the check itself reports
            // update_available, persist the flag ourselves so the banner
            // surfaces on this UI open.
            chrome.runtime.requestUpdateCheck((status, details) => {
                if (chrome.runtime.lastError) {
                    console.warn('requestUpdateCheck:', chrome.runtime.lastError.message);
                    return;
                }
                if (status === 'update_available' && details?.version) {
                    void chrome.storage.local.set({
                        [UPDATE_STORAGE_KEY]: {
                            available: true,
                            version: details.version,
                            detectedAt: Date.now()
                        }
                    });
                }
            });
        } catch (e: any) {
            console.warn('requestUpdateCheck threw:', e?.message ?? e);
        }
    }

    async markReopenAfterUpdate(url: string): Promise<void> {
        if (!this.isAvailable()) return;
        try {
            await this.storage.set(REOPEN_STORAGE_KEY, { url, requestedAt: Date.now() });
        } catch (e) {
            // Best-effort: the user still gets the update, they just won't
            // auto-reopen. Swallow so the caller can proceed to reload.
            console.warn('markReopenAfterUpdate: failed to persist flag:', e);
        }
    }

    consumePostUpdateToast(ttlMs: number): Observable<{ version: string } | null> {
        if (!this.isAvailable()) return of(null);
        return defer(async () => {
            const entry = await this.storage.get<{ version: string; writtenAt: number }>(TOAST_STORAGE_KEY)
                .catch(() => undefined);
            // Always clear the key — stale or fresh.
            await this.storage.remove(TOAST_STORAGE_KEY).catch(() => undefined);
            if (!entry || typeof entry.version !== 'string' || typeof entry.writtenAt !== 'number') return null;
            if (Date.now() - entry.writtenAt > ttlMs) return null;
            return { version: entry.version };
        });
    }
}

function toState(value: unknown): UpdateState | null {
    const v = value as { available?: boolean; version: string; detectedAt: number } | undefined;
    return v?.available ? { version: v.version, detectedAt: v.detectedAt } : null;
}
