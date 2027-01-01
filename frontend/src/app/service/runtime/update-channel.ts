import { EMPTY, Observable } from 'rxjs';

export interface UpdateState {
    version: string;
    detectedAt: number;
    /** The app cannot install it: applying opens the page to download it from (the desktop app on macOS). */
    manual?: true;
}

// NOTE: keep in sync with `electron/shared/ipc-channels.ts`, which the renderer cannot import.
/** What a check the user asked for found. `unsupported`: this build never checks. */
export type UpdateCheckOutcome =
    | { state: 'current'; version: string }
    | { state: 'available'; version: string; manual?: true }
    | { state: 'unsupported' }
    | { state: 'error'; message: string };

/** Every stream here emits in the zone it was subscribed from, whatever the host raised it from (`inSubscribersZone`). */
export abstract class UpdateChannel {
    abstract isAvailable(): boolean;
    abstract getStoredUpdate(): Observable<UpdateState | null>;
    abstract storageChanges$(): Observable<UpdateState | null>;
    abstract requestUpdateCheck(): void;

    /**
     * Persist a "please reopen this URL after the queued update applies" flag.
     * Called by the service immediately before triggering `RuntimeInfo.applyUpdate()`.
     * Best-effort: failures are swallowed (logged) so the update still proceeds.
     */
    abstract markReopenAfterUpdate(url: string): Promise<void>;

    /**
     * Read + atomically clear the post-update toast flag the background SW
     * leaves behind after re-opening a tab. Returns null when no fresh entry
     * exists (missing / malformed / older than `ttlMs`).
     */
    abstract consumePostUpdateToast(ttlMs: number): Observable<{ version: string } | null>;

    // Desktop's; the defaults do nothing.

    /** The user asking for a check (desktop: Help › Check for Updates). */
    checkRequests$(): Observable<void> {
        return EMPTY;
    }

    /** Checks now, for the user who asked. */
    checkNow(): Promise<UpdateCheckOutcome> {
        return Promise.resolve({ state: 'unsupported' });
    }

    /** One line each time an update known to exist fails to download. A failed check is not one. */
    downloadFailures$(): Observable<string> {
        return EMPTY;
    }
}
