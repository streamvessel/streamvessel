import { Inject, Injectable, NgZone, OnDestroy } from '@angular/core';
import { Observable, Subject, defer } from 'rxjs';
import { KeyValueStorage } from '../key-value-storage';
import { UpdateChannel, UpdateCheckOutcome, UpdateState } from '../update-channel';
import type { UpdaterStatusEvent } from './electron-api';
import { inSubscribersZone } from '../../../utils/zone';

const UPDATE_STORAGE_KEY = 'extensionUpdate';
const REOPEN_STORAGE_KEY = 'reopenAfterUpdate';
const TOAST_STORAGE_KEY = 'updateAppliedToast';
/** The Help menu item's command (electron/shared/ipc-channels.ts `CHECK_FOR_UPDATES_COMMAND`). */
const CHECK_FOR_UPDATES_COMMAND = 'check-for-updates';

@Injectable()
export class DesktopUpdateChannel extends UpdateChannel implements OnDestroy {
    private changes$ = new Subject<UpdateState | null>();
    private failures$ = new Subject<string>();
    private unsubscribe?: () => void;

    constructor(@Inject(KeyValueStorage) private kv: KeyValueStorage, private zone: NgZone) {
        super();
        if (!window.electronAPI) return;
        this.unsubscribe = window.electronAPI.updater.onStatus((event) => this.handleStatus(event));
        // The main process starts its first update check before this window
        // exists, and broadcasts aren't buffered — on a fast connection
        // 'update-downloaded' can fire before Angular has constructed this
        // service. Pull whatever it latched so that event isn't lost until the
        // next 6h check.
        window.electronAPI.updater.getStatus()
            // Only an update to offer: a latched download error would toast again on every
            // reload of this window, the crash recovery's included.
            .then((status) => { if (status && status.state !== 'error') this.handleStatus(status); })
            .catch((err) => console.warn('DesktopUpdateChannel: status replay failed:', err));
    }

    private handleStatus(event: UpdaterStatusEvent): void {
        // A failed check stays in main.log: offline, it would otherwise greet every launch.
        if (event.state === 'error' && event.during === 'download') this.failures$.next(event.message);
        // An update found is offered once it is downloaded, or at once where the user downloads it.
        const manual = event.state === 'available' && event.manual;
        if (event.state !== 'downloaded' && !manual) return;
        const state: UpdateState = { version: event.version, detectedAt: Date.now(), ...(manual ? { manual } : {}) };
        this.kv.set(UPDATE_STORAGE_KEY, { available: true, ...state })
            .catch((err) => console.warn('DesktopUpdateChannel: persist failed:', err));
        this.changes$.next(state);
    }

    isAvailable(): boolean {
        return !!window.electronAPI;
    }

    getStoredUpdate(): Observable<UpdateState | null> {
        return defer(async () => {
            const v = await this.kv.get<UpdateState & { available?: boolean }>(UPDATE_STORAGE_KEY);
            return v?.available ? { version: v.version, detectedAt: v.detectedAt, ...(v.manual ? { manual: v.manual } : {}) } : null;
        });
    }

    storageChanges$(): Observable<UpdateState | null> {
        return this.changes$.pipe(inSubscribersZone(this.zone));
    }

    requestUpdateCheck(): void {
        // The main process checks at launch and every 6h on its own; checkNow is the user's.
    }

    override checkRequests$(): Observable<void> {
        // Its own subscription, filtered before the zone: every other command would cost a pass.
        return new Observable<void>(subscriber => window.electronAPI.menu.onCommand(id => {
            if (id === CHECK_FOR_UPDATES_COMMAND) subscriber.next();
        })).pipe(inSubscribersZone(this.zone));
    }

    override checkNow(): Promise<UpdateCheckOutcome> {
        return window.electronAPI.updater.check();
    }

    override downloadFailures$(): Observable<string> {
        return this.failures$.pipe(inSubscribersZone(this.zone));
    }

    async markReopenAfterUpdate(url: string): Promise<void> {
        try {
            await this.kv.set(REOPEN_STORAGE_KEY, { url, requestedAt: Date.now() });
        } catch (err) {
            // Best-effort: the user still gets the update, they just won't auto-reopen.
            console.warn('DesktopUpdateChannel.markReopenAfterUpdate failed:', err);
        }
    }

    consumePostUpdateToast(ttlMs: number): Observable<{ version: string } | null> {
        return defer(async () => {
            const entry = await this.kv.get<{ version: string; writtenAt: number }>(TOAST_STORAGE_KEY);
            // Always clear — stale or fresh.
            if (entry !== undefined) await this.kv.remove(TOAST_STORAGE_KEY);
            if (!entry || typeof entry.version !== 'string' || typeof entry.writtenAt !== 'number') return null;
            if (Date.now() - entry.writtenAt > ttlMs) return null;
            return { version: entry.version };
        });
    }

    ngOnDestroy(): void {
        this.unsubscribe?.();
    }
}
